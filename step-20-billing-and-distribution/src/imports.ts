/**
 * Bulk order imports (step 12).
 *
 * bulk_import_orders parses the CSV, records an `imports` row, and puts the
 * rows on a Cloudflare Queue in batches. The Worker's queue() handler (below)
 * reads each batch, re-checks the user, writes one order per row into the
 * company's own database, and records every row as done or failed in
 * `import_rows`. Queues deliver at least once, so a batch can arrive twice:
 * every order has a fixed ID built from the import and the row number, and a
 * row that is already recorded is skipped, so a repeat changes nothing.
 */
import type { Client } from "pg";
import { z } from "zod";
import { planStillAllowsHeavyWork } from "./billing";
import { currentRole } from "./context";
import { createOrder } from "./orders";
import { forTenant, placementFor, type RouterEnv } from "./router";
import { type TenantEnvelope, ToolError, notFound } from "./tenant";

// Step 18: "<worker>-order-imports" and "<worker>-order-imports-dlq", one pair per environment.
export const isImportsDlq = (queue: string) => queue.endsWith("-order-imports-dlq");

export const HEADER = ["customerId", "productId", "quantity", "orderDate"] as const;
export const LIMITS = { maxBytes: 256 * 1024, maxRows: 1000, batchSize: 50, fieldChars: 64, messagesPerSend: 5 } as const;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface RawRow {
  /** 1 for the first data row (the header is not counted). */
  row: number;
  /** How many columns the line had. */
  cols: number;
  customerId: string;
  productId: string;
  quantity: string;
  orderDate: string;
}

export const RawRowSchema = z.object({
  row: z.number().int().min(1).max(LIMITS.maxRows),
  cols: z.number().int().min(0).max(100),
  customerId: z.string().max(LIMITS.fieldChars),
  productId: z.string().max(LIMITS.fieldChars),
  quantity: z.string().max(LIMITS.fieldChars),
  orderDate: z.string().max(LIMITS.fieldChars),
});

/** One queue message: a batch of rows, wrapped in the tenant envelope (step 7). */
export const ImportMessageSchema = z.object({
  envelope: z.object({ orgId: z.string().min(1), userId: z.string().min(1), requestId: z.string().min(1) }),
  importId: z.string().regex(/^imp_[a-f0-9]{12}$/),
  rows: z.array(RawRowSchema).min(1).max(LIMITS.batchSize),
});
export type ImportMessage = z.infer<typeof ImportMessageSchema>;

export type ImportEnv = RouterEnv & { AUTH_DB: D1Database };

// ------------------------------------------------------------------- the CSV

/** A small CSV reader: commas, quoted fields with "" for a quote, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else field += c;
  }
  if (quoted) throw new ToolError("The CSV has a quote that is never closed. Fix that line and send it again.");
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0].trim() === ""));
}

/**
 * Check the size and the header, and return the data rows. Only the file as a
 * whole can be refused here; a bad row is reported later, with its row number.
 */
export function parseImportCsv(csv: string): RawRow[] {
  if (new TextEncoder().encode(csv).length > LIMITS.maxBytes) {
    throw new ToolError(`The CSV is larger than ${LIMITS.maxBytes / 1024} KB. Send it in smaller files of up to ${LIMITS.maxRows} rows.`);
  }
  const lines = parseCsv(csv.replace(/^﻿/, ""));
  const header = (lines[0] ?? []).map((h) => h.trim());
  if (header.length !== HEADER.length || HEADER.some((h, i) => header[i] !== h)) {
    throw new ToolError(`The first line must be exactly this header: ${HEADER.join(",")}. It was: ${header.join(",").slice(0, 120) || "(empty)"}.`);
  }
  const data = lines.slice(1);
  if (data.length === 0) throw new ToolError("The CSV has a header but no rows to import.");
  if (data.length > LIMITS.maxRows) {
    throw new ToolError(`The CSV has ${data.length} rows. The limit is ${LIMITS.maxRows} per import, so split the file and import it in parts.`);
  }
  const cut = (s: string | undefined) => (s ?? "").trim().slice(0, LIMITS.fieldChars);
  return data.map((r, i) => ({
    row: i + 1,
    cols: r.length,
    customerId: cut(r[0]),
    productId: cut(r[1]),
    quantity: cut(r[2]),
    orderDate: cut(r[3]),
  }));
}

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** What is wrong with a row, in words the model can pass on, or null if it is fine. */
export function rowProblem(r: RawRow, today: string): string | null {
  if (r.cols !== HEADER.length) return `Expected ${HEADER.length} columns but found ${r.cols}.`;
  if (!ID.test(r.customerId)) return "customerId must be an ID like cus_003.";
  if (!ID.test(r.productId)) return "productId must be an ID like prd_004.";
  if (!/^\d{1,4}$/.test(r.quantity) || Number(r.quantity) < 1 || Number(r.quantity) > 1000) {
    return "quantity must be a whole number from 1 to 1000.";
  }
  if (!z.iso.date().safeParse(r.orderDate).success) return "orderDate must be a real date written YYYY-MM-DD.";
  if (r.orderDate > today) return `orderDate ${r.orderDate} is in the future.`;
  return null;
}

// ----------------------------------------------------------------- the import

export function newImportId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `imp_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The same order ID every time for one import and row, so a retry finds the order it already saved. */
export function importOrderId(importId: string, row: number): string {
  return `IMP-${importId.slice(4).toUpperCase()}-R${row}`;
}

export async function createImport(tx: Client, orgId: string, userId: string, importId: string, total: number): Promise<void> {
  await tx.query("INSERT INTO imports (org_id, import_id, user_id, total_rows) VALUES ($1, $2, $3, $4)", [orgId, importId, userId, total]);
}

export async function refuseImport(tx: Client, orgId: string, userId: string, importId: string, reason: string): Promise<void> {
  await tx.query(
    "UPDATE imports SET refusal_reason = $4 WHERE org_id = $1 AND import_id = $2 AND user_id = $3 AND refusal_reason IS NULL",
    [orgId, importId, userId, reason.slice(0, 300)],
  );
}

export const ImportStatusSchema = z.object({
  importId: z.string(),
  status: z.enum(["queued", "running", "completed", "completed_with_errors", "refused"]),
  finished: z.boolean(),
  totalRows: z.number().int(),
  rowsDone: z.number().int(),
  rowsFailed: z.number().int(),
  refusalReason: z.string().nullable(),
  failures: z.array(z.object({ row: z.number().int(), reason: z.string() })),
  moreFailures: z.number().int(),
});
export type ImportStatus = z.infer<typeof ImportStatusSchema>;

const FAILURES_SHOWN = 10;

/** Only the user who started the import can read it: the query filters on company and user. */
export async function importStatus(tx: Client, orgId: string, userId: string, importId: string): Promise<ImportStatus> {
  const head = await tx.query<{ total_rows: number; refusal_reason: string | null }>(
    "SELECT total_rows, refusal_reason FROM imports WHERE org_id = $1 AND import_id = $2 AND user_id = $3",
    [orgId, importId, userId],
  );
  if (head.rowCount === 0) throw notFound("Import", [importId]);
  const counts = await tx.query<{ status: string; n: number }>(
    "SELECT status, count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2 GROUP BY status",
    [orgId, importId],
  );
  const count = (s: string) => counts.rows.find((r) => r.status === s)?.n ?? 0;
  const rowsDone = count("done");
  const rowsFailed = count("failed");
  const failures = await tx.query<{ row_number: number; error_reason: string }>(
    "SELECT row_number, error_reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'failed' ORDER BY row_number LIMIT $3",
    [orgId, importId, FAILURES_SHOWN],
  );
  const totalRows = head.rows[0].total_rows;
  const refusalReason = head.rows[0].refusal_reason;
  const handled = rowsDone + rowsFailed;
  const status: ImportStatus["status"] = refusalReason
    ? "refused"
    : handled === 0
      ? "queued"
      : handled < totalRows
        ? "running"
        : rowsFailed > 0
          ? "completed_with_errors"
          : "completed";
  return {
    importId,
    status,
    finished: status === "refused" || status === "completed" || status === "completed_with_errors",
    totalRows,
    rowsDone,
    rowsFailed,
    refusalReason,
    failures: failures.rows.map((f) => ({ row: f.row_number, reason: f.error_reason })),
    moreFailures: Math.max(0, rowsFailed - failures.rows.length),
  };
}

// ---------------------------------------------------------------- the consumer

async function record(tx: Client, e: TenantEnvelope, importId: string, row: number, status: "done" | "failed", detail: string) {
  await tx.query(
    `INSERT INTO import_rows (org_id, import_id, row_number, status, order_id, error_reason)
     VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [e.orgId, importId, row, status, status === "done" ? detail : null, status === "failed" ? detail.slice(0, 300) : null],
  );
}

/** A Postgres data error (class 22 or 23) belongs to the row, not to the system, so retrying can't help. */
function isRowError(error: unknown): boolean {
  const code = (error as { code?: string }).code ?? "";
  return code.startsWith("22") || code.startsWith("23");
}

/**
 * Handle one queue message. It re-checks, right now, that the user who
 * started the import is still a member of the company (they may have been
 * removed since), and refuses the import if not. Errors that are the row's
 * own fault (unknown customer, bad value) are recorded against the row and
 * the batch goes on; any other error is thrown, so the queue retries the
 * message, and the rows already saved are skipped on the retry.
 */
export async function processImportMessage(env: ImportEnv, message: ImportMessage, now = new Date()): Promise<"done" | "refused" | "ignored"> {
  const { envelope: e, importId } = message;
  const { database } = await placementFor(env, e.orgId);
  const ctx = { orgId: e.orgId, database };
  const today = now.toISOString().slice(0, 10);

  const role = await currentRole(env.AUTH_DB, e.userId, e.orgId);

  return forTenant(ctx, env, async (tx) => {
    const found = await tx.query<{ refusal_reason: string | null }>(
      "SELECT refusal_reason FROM imports WHERE org_id = $1 AND import_id = $2 AND user_id = $3",
      [e.orgId, importId, e.userId],
    );
    // A message for an import this user never started: do nothing.
    if (found.rowCount === 0) return "ignored";
    if (found.rows[0].refusal_reason) return "refused";
    if (!role) {
      await refuseImport(tx, e.orgId, e.userId, importId, "The user who started this import is no longer a member of the company, so the import was stopped.");
      return "refused";
    }

    // Step 20: the plan is checked again at run time, from Neon. A company that
    // cancelled (or dropped to Free) while this import was queued stops here.
    if (!(await planStillAllowsHeavyWork(env, e.orgId))) {
      await refuseImport(tx, e.orgId, e.userId, importId, "This company's plan no longer includes imports, so the import was stopped. Upgrade the plan and start it again.");
      return "refused";
    }

    const seen = await tx.query<{ row_number: number }>(
      "SELECT row_number FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = ANY($3::int[])",
      [e.orgId, importId, message.rows.map((r) => r.row)],
    );
    const already = new Set(seen.rows.map((r) => r.row_number));

    for (const r of message.rows) {
      if (already.has(r.row)) continue;
      const problem = rowProblem(r, today);
      if (problem) {
        await record(tx, e, importId, r.row, "failed", problem);
        continue;
      }
      await tx.query("SAVEPOINT import_row");
      try {
        const order = await createOrder(
          tx,
          e.orgId,
          { customer_id: r.customerId, order_date: r.orderDate, items: [{ product_id: r.productId, quantity: Number(r.quantity) }] },
          importOrderId(importId, r.row),
        );
        await record(tx, e, importId, r.row, "done", order.orderId);
        await tx.query("RELEASE SAVEPOINT import_row");
      } catch (error) {
        await tx.query("ROLLBACK TO SAVEPOINT import_row");
        if (error instanceof ToolError) await record(tx, e, importId, r.row, "failed", error.message);
        else if (isRowError(error)) await record(tx, e, importId, r.row, "failed", "The database rejected this row's values.");
        else throw error;
      }
    }
    return "done";
  });
}

/**
 * The dead-letter queue's consumer: a message that ran out of retries lands
 * here. Mark every row of it that is not recorded yet as failed, so the
 * import still finishes instead of waiting for rows that will never come.
 */
export async function failImportMessage(env: ImportEnv, message: ImportMessage, reason: string): Promise<void> {
  const { envelope: e, importId } = message;
  const { database } = await placementFor(env, e.orgId);
  await forTenant({ orgId: e.orgId, database }, env, async (tx) => {
    // Only for an import this user started in this company.
    await tx.query(
      `INSERT INTO import_rows (org_id, import_id, row_number, status, error_reason)
       SELECT i.org_id, i.import_id, n, 'failed', $5
         FROM imports i, unnest($4::int[]) AS n
        WHERE i.org_id = $1 AND i.import_id = $2 AND i.user_id = $3
       ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
      [e.orgId, importId, e.userId, message.rows.map((r) => r.row), reason.slice(0, 300)],
    );
  });
}

/** The Worker's queue() handler: the import queue and its dead-letter queue. */
export async function handleImportQueue(batch: MessageBatch<unknown>, env: ImportEnv): Promise<void> {
  const dead = isImportsDlq(batch.queue);
  for (const message of batch.messages) {
    const parsed = ImportMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      // Not ours, or damaged: retrying can't fix it.
      console.error("import message dropped: not a valid import message");
      message.ack();
      continue;
    }
    try {
      if (dead) await failImportMessage(env, parsed.data, "This batch kept failing, so its rows were not imported. Send these rows again later.");
      else await processImportMessage(env, parsed.data);
      message.ack();
    } catch (error) {
      console.error("import batch failed, will retry", { attempt: message.attempts, code: (error as { code?: string }).code ?? "unknown" });
      message.retry({ delaySeconds: Math.min(60, 5 * message.attempts) });
    }
  }
}
