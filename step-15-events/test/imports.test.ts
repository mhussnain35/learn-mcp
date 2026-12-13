/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import {
  HEADER,
  LIMITS,
  chunk,
  failImportMessage,
  importOrderId,
  parseCsv,
  parseImportCsv,
  processImportMessage,
  rowProblem,
  type ImportMessage,
  type RawRow,
} from "../src/imports";
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

const subOf = (token: string) =>
  (JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string }).sub;

let a: { token: string; orgId: string; userId: string };
let b: { token: string; orgId: string; userId: string };

async function owner<T>(work: (c: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

const row = (n: number, customerId: string, productId: string, quantity: string, orderDate: string): RawRow => ({
  row: n, cols: 4, customerId, productId, quantity, orderDate,
});

const today = new Date().toISOString().slice(0, 10);
const HEAD = HEADER.join(",");

/** Start an import through the real tool and return its ID and the rows it queued. */
async function start(user: typeof a, csv: string) {
  const res = await callTool(user.token, "bulk_import_orders", { csv });
  expect(res.isError, res.content?.[0]?.text).toBeUndefined();
  return res.structuredContent as { importId: string; totalRows: number; batches: number; status: string };
}

const message = (user: typeof a, importId: string, rows: RawRow[]): ImportMessage => ({
  envelope: { orgId: user.orgId, userId: user.userId, requestId: "test-request" },
  importId,
  rows,
});

async function status(user: typeof a, importId: string) {
  const res = await callTool(user.token, "get_import_status", { import_id: importId });
  expect(res.isError, res.content?.[0]?.text).toBeUndefined();
  return res.structuredContent as {
    status: string; finished: boolean; totalRows: number; rowsDone: number; rowsFailed: number;
    refusalReason: string | null; failures: Array<{ row: number; reason: string }>; moreFailures: number;
  };
}

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "import-a@example.com");
  const two = await connectNewUser(clientId, "import-b@example.com");
  a = { token: one.token, orgId: orgOf(one.token), userId: subOf(one.token) };
  b = { token: two.token, orgId: orgOf(two.token), userId: subOf(two.token) };
  await owner(async (c) => {
    await copyDemoData(c, a.orgId);
    await copyDemoData(c, b.orgId);
  });
});

describe("the CSV", () => {
  it("reads quoted fields, CRLF lines and blank lines", () => {
    expect(parseCsv('a,"b,c",d\r\n"x ""y""",2,3\n\n')).toEqual([["a", "b,c", "d"], ['x "y"', "2", "3"]]);
  });

  it("refuses a wrong header, no rows, too many rows and a file that is too big", () => {
    expect(() => parseImportCsv("customer,product,qty,date\ncus_001,prd_001,1,2026-01-01")).toThrow(/exactly this header/);
    expect(() => parseImportCsv(HEAD)).toThrow(/no rows/);
    const many = [HEAD, ...Array.from({ length: LIMITS.maxRows + 1 }, () => "cus_001,prd_001,1,2026-01-01")].join("\n");
    expect(() => parseImportCsv(many)).toThrow(/limit is 1000/);
    expect(() => parseImportCsv(`${HEAD}\n${"x".repeat(LIMITS.maxBytes)}`)).toThrow(/larger than/);
    expect(() => parseImportCsv(`${HEAD}\n"cus_001,prd_001`)).toThrow(/never closed/);
  });

  it("numbers data rows from 1 and keeps bad rows for the consumer to report", () => {
    const rows = parseImportCsv(`${HEAD}\ncus_001,prd_001,2,2026-01-05\ncus_002,prd_002\n`);
    expect(rows.map((r) => r.row)).toEqual([1, 2]);
    expect(rows[1].cols).toBe(2);
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it("says what is wrong with a row", () => {
    expect(rowProblem(row(1, "cus_001", "prd_001", "2", "2026-01-05"), today)).toBeNull();
    expect(rowProblem({ ...row(1, "cus_001", "prd_001", "2", "2026-01-05"), cols: 2 }, today)).toMatch(/Expected 4 columns/);
    expect(rowProblem(row(1, "bad id", "prd_001", "2", "2026-01-05"), today)).toMatch(/customerId/);
    expect(rowProblem(row(1, "cus_001", "prd_001", "-5", "2026-01-05"), today)).toMatch(/quantity/);
    expect(rowProblem(row(1, "cus_001", "prd_001", "2", "2026-13-45"), today)).toMatch(/orderDate/);
    expect(rowProblem(row(1, "cus_001", "prd_001", "2", "2999-01-01"), today)).toMatch(/future/);
  });
});

describe("bulk_import_orders and the consumer", () => {
  const csv = [
    HEAD,
    "cus_001,prd_001,2,2026-01-05",
    "cus_unknown,prd_001,1,2026-01-06", // customer that doesn't exist
    "cus_002,prd_002,-5,2026-01-07", // bad quantity
    "cus_003,prd_003,3,2026-01-08",
    "cus_002,prd_nope,1,2026-01-09", // product that doesn't exist
  ].join("\n");

  it("answers at once with an import ID, then the consumer imports the good rows and reports the bad ones", async () => {
    const started = await start(a, csv);
    expect(started).toMatchObject({ totalRows: 5, batches: 1, status: "queued" });
    expect(started.importId).toMatch(/^imp_[a-f0-9]{12}$/);

    // The local queue may or may not have delivered yet: run the consumer
    // ourselves. Running it again on top proves a repeat is harmless.
    const rows = parseImportCsv(csv);
    expect(await processImportMessage(env, message(a, started.importId, rows))).toBe("done");

    const s = await status(a, started.importId);
    expect(s).toMatchObject({ status: "completed_with_errors", finished: true, totalRows: 5, rowsDone: 2, rowsFailed: 3 });
    expect(s.failures.map((f) => f.row)).toEqual([2, 3, 5]);
    expect(s.failures[0].reason).toMatch(/Customer not found/);
    expect(s.failures[1].reason).toMatch(/quantity/);
    expect(s.failures[2].reason).toMatch(/Product not found/);
  });

  it("is idempotent: a message delivered twice never makes a second order", async () => {
    const started = await start(a, `${HEAD}\ncus_001,prd_001,1,2026-02-01\ncus_002,prd_002,2,2026-02-02`);
    const msg = message(a, started.importId, parseImportCsv(`${HEAD}\ncus_001,prd_001,1,2026-02-01\ncus_002,prd_002,2,2026-02-02`));
    await processImportMessage(env, msg);
    await processImportMessage(env, msg);
    await processImportMessage(env, msg);

    const counts = await owner(async (c) => {
      await c.query("SELECT set_config('app.tenant_id', $1, false)", [a.orgId]);
      const orders = await c.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id LIKE $2", [a.orgId, `${importOrderId(started.importId, 1).split("-R")[0]}-R%`]);
      const rowsSaved = await c.query("SELECT count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2", [a.orgId, started.importId]);
      return { orders: orders.rows[0].n, rows: rowsSaved.rows[0].n };
    });
    expect(counts).toEqual({ orders: 2, rows: 2 });
    expect(await status(a, started.importId)).toMatchObject({ status: "completed", rowsDone: 2, rowsFailed: 0 });
  });

  it("splits a big file into batches of 50 and shows progress", async () => {
    const lines = Array.from({ length: 120 }, (_, i) => `cus_001,prd_001,1,2026-03-${String((i % 27) + 1).padStart(2, "0")}`);
    const big = `${HEAD}\n${lines.join("\n")}`;
    const started = await start(a, big);
    expect(started.batches).toBe(3);
    const batches = chunk(parseImportCsv(big), LIMITS.batchSize);
    await processImportMessage(env, message(a, started.importId, batches[0]));
    expect(await status(a, started.importId)).toMatchObject({ status: "running", finished: false, rowsDone: 50 });
    await processImportMessage(env, message(a, started.importId, batches[1]));
    await processImportMessage(env, message(a, started.importId, batches[2]));
    expect(await status(a, started.importId)).toMatchObject({ status: "completed", finished: true, rowsDone: 120 });
  });

  it("stops an import whose user was removed, and records why", async () => {
    const started = await start(a, `${HEAD}\ncus_001,prd_001,1,2026-04-01`);
    // The user is no longer a member by the time the message runs.
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(a.userId, a.orgId).run();
    try {
      const outcome = await processImportMessage(env, message(a, started.importId, parseImportCsv(`${HEAD}\ncus_001,prd_001,1,2026-04-01`)));
      expect(outcome).toBe("refused");
    } finally {
      await env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), a.orgId, a.userId, "owner", new Date().toISOString()).run();
    }
    const s = await status(a, started.importId);
    expect(s).toMatchObject({ status: "refused", finished: true, rowsDone: 0 });
    expect(s.refusalReason).toMatch(/no longer a member/);
    const orders = await owner((c) => c.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id LIKE $2", [a.orgId, `IMP-${started.importId.slice(4).toUpperCase()}-R%`]));
    expect(orders.rows[0].n).toBe(0);
  });

  it("a message that runs out of retries is marked failed in the dead-letter queue, so the import still finishes", async () => {
    const started = await start(a, `${HEAD}\ncus_001,prd_001,1,2026-05-01\ncus_002,prd_002,1,2026-05-02`);
    const msg = message(a, started.importId, parseImportCsv(`${HEAD}\ncus_001,prd_001,1,2026-05-01\ncus_002,prd_002,1,2026-05-02`));
    await failImportMessage(env, msg, "This batch kept failing, so its rows were not imported.");
    await failImportMessage(env, msg, "again"); // a repeat changes nothing
    const s = await status(a, started.importId);
    expect(s).toMatchObject({ status: "completed_with_errors", finished: true, rowsDone: 0, rowsFailed: 2 });
    expect(s.failures[0].reason).toMatch(/kept failing/);
  });
});

describe("tenant isolation", () => {
  it("another company's user can't read an import, and a message can't write into someone else's import", async () => {
    const started = await start(a, `${HEAD}\ncus_001,prd_001,1,2026-06-01`);
    const peek = await callTool(b.token, "get_import_status", { import_id: started.importId });
    expect(peek.isError).toBe(true);
    expect(peek.content?.[0]?.text).toMatch(/Import not found/);

    // A forged message: company B's envelope naming company A's import.
    const forged = message(b, started.importId, parseImportCsv(`${HEAD}\ncus_001,prd_001,1,2026-06-01`));
    expect(await processImportMessage(env, forged)).toBe("ignored");
    await failImportMessage(env, forged, "forged");
    // Nothing was written for it, in either company. (The local queue may
    // already have run A's own message, which is fine: one row, none failed.)
    expect((await status(a, started.importId)).rowsFailed).toBe(0);
    const inB = await owner((c) => c.query("SELECT count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2", [b.orgId, started.importId]));
    expect(inB.rows[0].n).toBe(0);
  });

  it("a second user in the same company can't read the first user's import either", async () => {
    const clientId = await registerClient();
    const started = await start(a, `${HEAD}\ncus_001,prd_001,1,2026-06-02`);
    const other = await connectNewUser(clientId, "import-c@example.com");
    const peek = await callTool(other.token, "get_import_status", { import_id: started.importId });
    expect(peek.isError).toBe(true);
  });

  it("rejects a bad header from the tool with a message the model can act on", async () => {
    const res = await callTool(a.token, "bulk_import_orders", { csv: "a,b,c\n1,2,3" });
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toContain(HEAD);
  });
});
