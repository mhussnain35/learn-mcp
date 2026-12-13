/**
 * Year-end sales reports as a Cloudflare Workflow (step 13).
 *
 * start_sales_report records a `report_runs` row and starts one Workflow
 * instance (its ID is the run ID). The instance reads the year's orders in
 * pages, builds the report, saves a draft, then waits for an admin to
 * approve it. Every piece of work is a named `step.do`: a finished step's
 * result is saved, so a crash or redeploy resumes instead of starting over,
 * and a failed step is retried, so every step is safe to run twice.
 *
 * Step names are fixed strings (or fixed strings plus the page number),
 * never a time or a random value: the saved result is found by name.
 */
import { WorkflowEntrypoint, exports, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import type { Client } from "pg";
import { z } from "zod";
import { currentRole } from "./context";
import { forTenant, placementFor, type RouterEnv } from "./router";
import { type TenantEnvelope, ToolError } from "./tenant";

export const REPORT_WORKFLOW_NAME = "learn-mcp-step-13-sales-report";
export const APPROVAL_EVENT = "report-approval";
export const APPROVAL_TIMEOUT = "7 days";
/** Orders read per page step, and the most pages one run may use (40,000 orders). */
export const PAGE_SIZE = 200;
export const MAX_PAGES = 200;

export const RUN_ID = /^rep_[a-f0-9]{12}$/;
export const newRunId = () => `rep_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

export type ReportEnv = RouterEnv & { AUTH_DB: D1Database };

export interface ReportParams {
  envelope: TenantEnvelope;
  runId: string;
  year: number;
}

export const ApprovalSchema = z.object({ approverId: z.string().min(1).max(128) });

// ------------------------------------------------------------------ the maths

export type Totals = { orders: number; units: number; revenue: number };
export interface Partial {
  months: Record<string, Totals>;
  products: Record<string, { name: string; units: number; revenue: number }>;
  customers: Record<string, { name: string; orders: number; revenue: number }>;
}

export interface Report {
  year: number;
  totals: Totals;
  byMonth: Array<Totals & { month: string }>;
  topProducts: Array<{ productId: string; name: string; units: number; revenue: number }>;
  topCustomers: Array<{ customerId: string; name: string; orders: number; revenue: number }>;
}

const money = (cents: number) => Math.round(cents) / 100;

/** Add the pages' partial results together and rank them. Pure, so a replay gives the same report. */
export function buildReport(year: number, partials: Partial[]): Report {
  const months = new Map<string, Totals>();
  const products = new Map<string, { name: string; units: number; revenue: number }>();
  const customers = new Map<string, { name: string; orders: number; revenue: number }>();
  for (const p of partials) {
    for (const [m, t] of Object.entries(p.months)) {
      const cur = months.get(m) ?? { orders: 0, units: 0, revenue: 0 };
      months.set(m, { orders: cur.orders + t.orders, units: cur.units + t.units, revenue: cur.revenue + t.revenue });
    }
    for (const [id, t] of Object.entries(p.products)) {
      const cur = products.get(id) ?? { name: t.name, units: 0, revenue: 0 };
      products.set(id, { name: t.name, units: cur.units + t.units, revenue: cur.revenue + t.revenue });
    }
    for (const [id, t] of Object.entries(p.customers)) {
      const cur = customers.get(id) ?? { name: t.name, orders: 0, revenue: 0 };
      customers.set(id, { name: t.name, orders: cur.orders + t.orders, revenue: cur.revenue + t.revenue });
    }
  }
  const byMonth = [...months.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, t]) => ({ month, orders: t.orders, units: t.units, revenue: money(t.revenue) }));
  const totals = byMonth.reduce(
    (sum, m) => ({ orders: sum.orders + m.orders, units: sum.units + m.units, revenue: sum.revenue + m.revenue }),
    { orders: 0, units: 0, revenue: 0 },
  );
  const rank = <T extends { revenue: number }>(rows: T[]) => rows.sort((a, b) => b.revenue - a.revenue).slice(0, 10);
  return {
    year,
    totals: { ...totals, revenue: Math.round(totals.revenue * 100) / 100 },
    byMonth,
    topProducts: rank([...products.entries()].map(([productId, t]) => ({ productId, name: t.name, units: t.units, revenue: money(t.revenue) }))),
    topCustomers: rank([...customers.entries()].map(([customerId, t]) => ({ customerId, name: t.name, orders: t.orders, revenue: money(t.revenue) }))),
  };
}

// ---------------------------------------------------------------- the queries

type Status = "queued" | "running" | "awaiting_approval" | "published" | "refused" | "expired";

export async function createRun(tx: Client, orgId: string, userId: string, runId: string, year: number): Promise<void> {
  await tx.query("INSERT INTO report_runs (org_id, run_id, user_id, report_year) VALUES ($1, $2, $3, $4)", [orgId, runId, userId, year]);
}

async function setRun(tx: Client, orgId: string, runId: string, status: Status, step: string, reason: string | null = null): Promise<void> {
  await tx.query(
    "UPDATE report_runs SET status = $3, current_step = $4, refusal_reason = $5, updated_at = now() WHERE org_id = $1 AND run_id = $2",
    [orgId, runId, status, step, reason],
  );
}

/** Mark a run stopped (refused) with a reason the model can pass on. */
export async function refuseRun(tx: Client, orgId: string, runId: string, reason: string): Promise<void> {
  await setRun(tx, orgId, runId, "refused", "stopped", reason.slice(0, 300));
}

interface Page {
  partial: Partial;
  /** The last order ID read, or null when this was the final page. */
  nextCursor: string | null;
}

/** One page of the year's orders, by order ID, folded into small partial totals. */
export async function readPage(tx: Client, orgId: string, runId: string, year: number, cursor: string | null, pageNo: number, pageSize = PAGE_SIZE): Promise<Page> {
  await tx.query("UPDATE report_runs SET current_step = $3, updated_at = now() WHERE org_id = $1 AND run_id = $2", [orgId, runId, `read-sales-page-${pageNo}`]);
  const orders = await tx.query<{ order_id: string }>(
    `SELECT order_id FROM orders
      WHERE org_id = $1 AND order_date >= make_date($2, 1, 1) AND order_date < make_date($2 + 1, 1, 1)
        AND ($3::text IS NULL OR order_id > $3)
      ORDER BY order_id LIMIT $4`,
    [orgId, year, cursor, pageSize],
  );
  const partial: Partial = { months: {}, products: {}, customers: {} };
  if (orders.rowCount === 0) return { partial, nextCursor: null };
  const ids = orders.rows.map((r) => r.order_id);
  const items = await tx.query<{
    order_id: string; month: string; customer_id: string; customer: string;
    product_id: string; product: string; quantity: number; cents: number;
  }>(
    `SELECT o.order_id, to_char(o.order_date, 'YYYY-MM') AS month, cu.customer_id, cu.name AS customer,
            pr.product_id, pr.name AS product, oi.quantity,
            round(oi.quantity * oi.unit_price * 100)::float8 AS cents
       FROM orders o
       JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       JOIN products pr ON pr.org_id = oi.org_id AND pr.product_id = oi.product_id
      WHERE o.org_id = $1 AND o.order_id = ANY($2::text[])`,
    [orgId, ids],
  );
  const seen = new Set<string>();
  const customerOrders = new Set<string>();
  for (const r of items.rows) {
    const m = (partial.months[r.month] ??= { orders: 0, units: 0, revenue: 0 });
    if (!seen.has(r.order_id)) { seen.add(r.order_id); m.orders += 1; }
    m.units += r.quantity;
    m.revenue += r.cents;
    const p = (partial.products[r.product_id] ??= { name: r.product, units: 0, revenue: 0 });
    p.units += r.quantity;
    p.revenue += r.cents;
    const c = (partial.customers[r.customer_id] ??= { name: r.customer, orders: 0, revenue: 0 });
    if (!customerOrders.has(`${r.customer_id}|${r.order_id}`)) { customerOrders.add(`${r.customer_id}|${r.order_id}`); c.orders += 1; }
    c.revenue += r.cents;
  }
  return { partial, nextCursor: orders.rowCount === pageSize ? ids[ids.length - 1] : null };
}

async function saveDraft(tx: Client, orgId: string, runId: string, report: Report): Promise<void> {
  await tx.query(
    `INSERT INTO sales_reports (org_id, run_id, report) VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (org_id, run_id) DO UPDATE SET report = EXCLUDED.report`,
    [orgId, runId, JSON.stringify(report)],
  );
  await setRun(tx, orgId, runId, "awaiting_approval", "wait-for-approval");
}

async function publish(tx: Client, orgId: string, runId: string, approverId: string): Promise<void> {
  await tx.query("UPDATE sales_reports SET published_at = COALESCE(published_at, now()) WHERE org_id = $1 AND run_id = $2", [orgId, runId]);
  await tx.query(
    "UPDATE report_runs SET status = 'published', current_step = 'published', approved_by = $3, refusal_reason = NULL, updated_at = now() WHERE org_id = $1 AND run_id = $2",
    [orgId, runId, approverId],
  );
}

// --------------------------------------------------------------- the Workflow

type StepApi = Pick<WorkflowStep, "do" | "waitForEvent">;
const RETRY = { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "30 seconds" } as const;

export type RunResult = { status: "published" | "refused" | "expired"; reason?: string };

/**
 * The whole report job. Kept apart from the Workflow class so tests can run it
 * with a plain stand-in for `step`.
 */
export async function runSalesReport(env: ReportEnv, params: ReportParams, step: StepApi, options: { pageSize?: number } = {}): Promise<RunResult> {
  const pageSize = options.pageSize ?? PAGE_SIZE;
  const { envelope: e, runId, year } = params;
  const db = async <T>(work: (tx: Client) => Promise<T>): Promise<T> => {
    const { database } = await placementFor(env, e.orgId);
    return forTenant({ orgId: e.orgId, database }, env, work);
  };

  // 1. Start: the user who asked must still be in the company.
  const started = await step.do("mark-running", RETRY, async () => {
    if (!(await currentRole(env.AUTH_DB, e.userId, e.orgId))) {
      await db((tx) => refuseRun(tx, e.orgId, runId, "The user who started this report is no longer a member of the company, so the report was stopped."));
      return { ok: false };
    }
    await db((tx) => setRun(tx, e.orgId, runId, "running", "mark-running"));
    return { ok: true };
  });
  if (!started.ok) return { status: "refused", reason: "starter left the company" };

  // 2. Read the year in pages. Each result is a small partial total, so no
  //    step has to save thousands of rows.
  const partials: Partial[] = [];
  let cursor: string | null = null;
  let finished = false;
  for (let n = 1; n <= MAX_PAGES; n++) {
    const from: string | null = cursor;
    const page: Page = await step.do(`read-sales-page-${n}`, RETRY, () => db((tx) => readPage(tx, e.orgId, runId, year, from, n, pageSize)));
    partials.push(page.partial);
    if (!page.nextCursor) { finished = true; break; }
    cursor = page.nextCursor;
  }
  if (!finished) {
    const reason = `The report for ${year} has more than ${MAX_PAGES * pageSize} orders, which is more than one report can cover.`;
    await step.do("refuse-too-large", RETRY, () => db((tx) => refuseRun(tx, e.orgId, runId, reason)));
    return { status: "refused", reason };
  }

  // 3. Add the pages up, then save a draft (an upsert, so a retry changes nothing).
  const report = await step.do("compute-report", async () => buildReport(year, partials));
  await step.do("save-draft-report", RETRY, () => db((tx) => saveDraft(tx, e.orgId, runId, report)));

  // 4. Wait for an admin. The instance uses no CPU while it waits.
  let approverId: string;
  try {
    const event = await step.waitForEvent<{ approverId: string }>("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
    approverId = ApprovalSchema.parse(event.payload).approverId;
  } catch {
    await step.do("mark-expired", RETRY, () =>
      db((tx) => setRun(tx, e.orgId, runId, "expired", "stopped", `Nobody approved this report within ${APPROVAL_TIMEOUT}.`)),
    );
    return { status: "expired" };
  }

  // 5. Publish, but only if the people involved still have the right to.
  return step.do("publish-report", RETRY, async (): Promise<RunResult> => {
    if ((await currentRole(env.AUTH_DB, approverId, e.orgId)) !== "admin") {
      const reason = "The person who approved this report is no longer an admin of the company, so it was not published.";
      await db((tx) => refuseRun(tx, e.orgId, runId, reason));
      return { status: "refused", reason };
    }
    if (!(await currentRole(env.AUTH_DB, e.userId, e.orgId))) {
      const reason = "The user who started this report is no longer a member of the company, so it was not published.";
      await db((tx) => refuseRun(tx, e.orgId, runId, reason));
      return { status: "refused", reason };
    }
    await db((tx) => publish(tx, e.orgId, runId, approverId));
    return { status: "published" };
  });
}

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep): Promise<RunResult> {
    return runSalesReport(this.env as unknown as ReportEnv, event.payload, step);
  }
}

// ----------------------------------------------------- starting and checking

/**
 * The Workflow, reached through the Worker's own `exports` (declared in
 * cloudflare.config.ts). Looked up on every call, like the Durable Object in
 * step 11: `exports` is empty while the module is still loading.
 */
export function reportWorkflow(): Workflow<ReportParams> {
  const workflow = (exports as unknown as { SalesReportWorkflow?: Workflow<ReportParams> }).SalesReportWorkflow;
  if (!workflow) throw new ToolError("Sales reports are not available in this deployment.");
  return workflow;
}

export const ReportStatusSchema = z.object({
  runId: z.string(),
  year: z.number().int(),
  status: z.enum(["queued", "running", "awaiting_approval", "published", "refused", "expired"]),
  currentStep: z.string().nullable(),
  workflowStatus: z.string(),
  finished: z.boolean(),
  refusalReason: z.string().nullable(),
  approvedBy: z.string().nullable(),
  publishedAt: z.string().nullable(),
  error: z.string().nullable(),
  report: z.unknown().nullable(),
});
export type ReportStatus = z.infer<typeof ReportStatusSchema>;

/** The run's saved state, plus what the Workflow itself says. Only the caller's own company. */
export async function reportStatus(tx: Client, orgId: string, runId: string): Promise<ReportStatus> {
  const found = await tx.query<{
    year: number; status: ReportStatus["status"]; current_step: string | null; refusal_reason: string | null;
    approved_by: string | null; published_at: string | null; report: unknown;
  }>(
    `SELECT r.report_year AS year, r.status, r.current_step, r.refusal_reason, r.approved_by,
            s.published_at::text AS published_at, s.report
       FROM report_runs r LEFT JOIN sales_reports s ON s.org_id = r.org_id AND s.run_id = r.run_id
      WHERE r.org_id = $1 AND r.run_id = $2`,
    [orgId, runId],
  );
  if (found.rowCount === 0) throw new ToolError("No sales report run with that ID in your company. Check the runId that start_sales_report returned.");
  const r = found.rows[0];
  let workflowStatus = "unknown";
  let error: string | null = null;
  try {
    const instance = await reportWorkflow().get(runId);
    const s = await instance.status();
    workflowStatus = s.status;
    error = s.error ? String((s.error as { message?: string }).message ?? s.error).slice(0, 300) : null;
  } catch {
    // The instance may be gone or unreachable; the saved state above still answers.
  }
  return {
    runId,
    year: r.year,
    status: r.status,
    currentStep: r.current_step,
    workflowStatus,
    finished: r.status === "published" || r.status === "refused" || r.status === "expired",
    refusalReason: r.refusal_reason,
    approvedBy: r.approved_by,
    publishedAt: r.published_at,
    error,
    report: r.status === "awaiting_approval" || r.status === "published" ? r.report : null,
  };
}
