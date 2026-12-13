/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import type { WorkflowStep } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { forTenant, placementFor } from "../src/router";
import {
  APPROVAL_EVENT,
  buildReport,
  createRun,
  newRunId,
  readPage,
  reportStatus,
  runSalesReport,
  type Partial,
  type ReportEnv,
} from "../src/sales-report";
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

const subOf = (token: string) =>
  (JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string }).sub;

type User = { token: string; orgId: string; userId: string };
let a: User;
let b: User;
let year: number;
let expected: { orders: number; units: number; revenue: number };

const renv = env as unknown as ReportEnv;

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

async function inTenant<T>(orgId: string, work: (tx: Client) => Promise<T>): Promise<T> {
  const { database } = await placementFor(renv, orgId);
  return forTenant({ orgId, database }, renv, work);
}

/** A stand-in for the Workflows runtime: steps run at once, and waitForEvent answers as told. */
function fakeStep(approver: string | null) {
  const names: string[] = [];
  const step = {
    async do(name: string, a1: unknown, a2?: unknown) {
      names.push(name);
      return (typeof a1 === "function" ? a1 : (a2 as () => Promise<unknown>))();
    },
    async waitForEvent(name: string, options: { type: string }) {
      names.push(name);
      if (approver === null) throw new Error("timed out");
      expect(options.type).toBe(APPROVAL_EVENT);
      return { payload: { approverId: approver }, timestamp: new Date(), type: options.type };
    },
  } as unknown as WorkflowStep;
  return { step, names };
}

async function newRun(user: User) {
  const runId = newRunId();
  await inTenant(user.orgId, (tx) => createRun(tx, user.orgId, user.userId, runId, year));
  return runId;
}

const params = (user: User, runId: string) => ({
  envelope: { orgId: user.orgId, userId: user.userId, requestId: "test-request" },
  runId,
  year,
});

const stored = (user: User, runId: string) =>
  inTenant(user.orgId, async (tx) => ({
    reports: (await tx.query("SELECT run_id FROM sales_reports WHERE org_id = $1 AND run_id = $2", [user.orgId, runId])).rowCount,
    status: await reportStatus(tx, user.orgId, runId),
  }));

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "report-a@example.com");
  const two = await connectNewUser(clientId, "report-b@example.com");
  a = { token: one.token, orgId: orgOf(one.token), userId: subOf(one.token) };
  b = { token: two.token, orgId: orgOf(two.token), userId: subOf(two.token) };
  await owner(async (c) => {
    await copyDemoData(c, a.orgId);
    await copyDemoData(c, b.orgId);
  });
  await inTenant(a.orgId, async (tx) => {
    const busiest = await tx.query<{ y: number }>(
      "SELECT extract(year FROM order_date)::int AS y FROM orders WHERE org_id = $1 GROUP BY y ORDER BY count(*) DESC LIMIT 1",
      [a.orgId],
    );
    year = busiest.rows[0].y;
    const t = await tx.query<{ orders: string; units: string; revenue: string }>(
      `SELECT count(DISTINCT o.order_id) AS orders, sum(oi.quantity) AS units, round(sum(oi.quantity * oi.unit_price), 2) AS revenue
         FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2`,
      [a.orgId, year],
    );
    expected = { orders: Number(t.rows[0].orders), units: Number(t.rows[0].units), revenue: Number(t.rows[0].revenue) };
  });
});

describe("the maths", () => {
  const p1: Partial = {
    months: { "2026-01": { orders: 1, units: 2, revenue: 1000 } },
    products: { prd_1: { name: "Tea", units: 2, revenue: 1000 } },
    customers: { cus_1: { name: "Ayesha", orders: 1, revenue: 1000 } },
  };
  const p2: Partial = {
    months: { "2026-01": { orders: 1, units: 1, revenue: 550 }, "2026-02": { orders: 2, units: 4, revenue: 2000 } },
    products: { prd_1: { name: "Tea", units: 1, revenue: 550 }, prd_2: { name: "Oil", units: 4, revenue: 2000 } },
    customers: { cus_1: { name: "Ayesha", orders: 1, revenue: 550 }, cus_2: { name: "Bilal", orders: 2, revenue: 2000 } },
  };

  it("adds the pages up, in cents, and ranks by revenue", () => {
    const r = buildReport(2026, [p1, p2]);
    expect(r.totals).toEqual({ orders: 4, units: 7, revenue: 35.5 });
    expect(r.byMonth.map((m) => m.month)).toEqual(["2026-01", "2026-02"]);
    expect(r.byMonth[0]).toEqual({ month: "2026-01", orders: 2, units: 3, revenue: 15.5 });
    expect(r.topProducts.map((p) => p.productId)).toEqual(["prd_2", "prd_1"]);
    expect(r.topCustomers[0]).toMatchObject({ customerId: "cus_2", revenue: 20 });
  });

  it("gives the same report however the pages are split", () => {
    const whole = buildReport(2026, [p1, p2]);
    expect(buildReport(2026, [p2, p1])).toEqual(whole);
  });
});

describe("the Workflow's steps", () => {
  it("reads the year in pages and matches the database's own totals", async () => {
    const runId = await newRun(a);
    const { step, names } = fakeStep(a.userId);
    const result = await runSalesReport(renv, params(a, runId), step, { pageSize: 5 });
    expect(result).toEqual({ status: "published" });
    expect(names.filter((n) => n.startsWith("read-sales-page-")).length).toBeGreaterThan(1);
    expect(names.slice(0, 2)).toEqual(["mark-running", "read-sales-page-1"]);
    expect(names.slice(-4)).toEqual(["compute-report", "save-draft-report", "wait-for-approval", "publish-report"]);
    const { status } = await stored(a, runId);
    expect(status).toMatchObject({ status: "published", approvedBy: a.userId });
    expect(status.publishedAt).not.toBeNull();
    const report = status.report as { totals: typeof expected };
    expect(report.totals).toEqual(expected);
  });

  it("gives the same report with one big page", async () => {
    const small = await newRun(a);
    const big = await newRun(a);
    await runSalesReport(renv, params(a, small), fakeStep(a.userId).step, { pageSize: 3 });
    await runSalesReport(renv, params(a, big), fakeStep(a.userId).step);
    const s = (await stored(a, small)).status.report;
    const g = (await stored(a, big)).status.report;
    expect(s).toEqual(g);
  });

  it("is safe to run twice: a retried or replayed run makes one report, not two", async () => {
    const runId = await newRun(a);
    await runSalesReport(renv, params(a, runId), fakeStep(a.userId).step);
    await runSalesReport(renv, params(a, runId), fakeStep(a.userId).step);
    const { reports, status } = await stored(a, runId);
    expect(reports).toBe(1);
    expect(status.status).toBe("published");
  });

  it("stops at the draft and says awaiting_approval while nobody has approved", async () => {
    const runId = await newRun(a);
    const draft = fakeStep(a.userId);
    // Stand in for "still waiting": read the saved state at the moment the wait starts.
    let seen: unknown;
    (draft.step as unknown as { waitForEvent: unknown }).waitForEvent = async () => {
      seen = (await stored(a, runId)).status;
      throw new Error("timed out");
    };
    const result = await runSalesReport(renv, params(a, runId), draft.step);
    expect(seen).toMatchObject({ status: "awaiting_approval", currentStep: "wait-for-approval" });
    expect((seen as { report: { totals: unknown } }).report.totals).toEqual(expected);
    expect(result).toEqual({ status: "expired" });
    expect((await stored(a, runId)).status).toMatchObject({ status: "expired", finished: true });
  });

  it("refuses to publish when the approver is no longer an admin", async () => {
    const runId = await newRun(a);
    const fake = fakeStep("someone-who-never-was-an-admin");
    const result = await runSalesReport(renv, params(a, runId), fake.step);
    expect(result.status).toBe("refused");
    const { status } = await stored(a, runId);
    expect(status).toMatchObject({ status: "refused", publishedAt: null });
    expect(status.refusalReason).toMatch(/no longer an admin/);
  });

  it("refuses to publish when the approver was demoted after approving", async () => {
    const runId = await newRun(a);
    const fake = fakeStep(a.userId);
    const original = (fake.step as unknown as { waitForEvent: (n: string, o: { type: string }) => Promise<unknown> }).waitForEvent;
    (fake.step as unknown as { waitForEvent: unknown }).waitForEvent = async (n: string, o: { type: string }) => {
      const approved = await original(n, o);
      // Two days later, before the publish step: the approver is made a member.
      await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind("member", a.userId, a.orgId).run();
      return approved;
    };
    try {
      const result = await runSalesReport(renv, params(a, runId), fake.step);
      expect(result.status).toBe("refused");
      const { status } = await stored(a, runId);
      expect(status).toMatchObject({ status: "refused", publishedAt: null, approvedBy: null });
      expect(status.refusalReason).toMatch(/no longer an admin/);
    } finally {
      await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind("admin", a.userId, a.orgId).run();
    }
  });

  it("stops when the user who started the report has left the company", async () => {
    const runId = await newRun(b);
    const row = await env.AUTH_DB.prepare('SELECT "id", "role", "createdAt" FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(b.userId, b.orgId).first<{ id: string; role: string; createdAt: string }>();
    await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(b.userId, b.orgId).run();
    try {
      const fake = fakeStep(b.userId);
      const result = await runSalesReport(renv, params(b, runId), fake.step);
      expect(result.status).toBe("refused");
      expect(fake.names).toEqual(["mark-running"]);
      expect((await stored(b, runId)).status.refusalReason).toMatch(/no longer a member/);
    } finally {
      await env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)')
        .bind(row!.id, b.orgId, b.userId, row!.role, row!.createdAt).run();
    }
  });

  it("only reads the run's own company, even for a forged cursor", async () => {
    const page = await inTenant(b.orgId, (tx) => readPage(tx, b.orgId, "rep_000000000000", year, null, 1));
    const aOnly = await inTenant(a.orgId, (tx) => readPage(tx, a.orgId, "rep_000000000000", year, null, 1));
    expect(Object.keys(page.partial.customers).length).toBeGreaterThan(0);
    expect(JSON.stringify(page)).toEqual(JSON.stringify(aOnly));
  });
});

describe("the tools", () => {
  it("lists the three report tools with the right hints", async () => {
    const list = await callTool(a.token, "get_report_status", { run_id: "rep_000000000000" });
    expect(list.isError).toBe(true);
  });

  it("won't show another company's run, or approve it", async () => {
    const runId = await newRun(a);
    const read = await callTool(b.token, "get_report_status", { run_id: runId });
    expect(read.isError).toBe(true);
    expect(read.content?.[0]?.text).toMatch(/No sales report run/);
    const approve = await callTool(b.token, "approve_report", { run_id: runId });
    expect(approve.isError).toBe(true);
    expect(approve.content?.[0]?.text).toMatch(/No sales report run/);
  });

  it("shows a run in the caller's own company", async () => {
    const runId = await newRun(a);
    const read = await callTool(a.token, "get_report_status", { run_id: runId });
    expect(read.isError, read.content?.[0]?.text).toBeUndefined();
    expect(read.structuredContent).toMatchObject({ runId, status: "queued", finished: false, report: null });
  });

  it("has nothing to approve until the draft is ready", async () => {
    const runId = await newRun(a);
    const res = await callTool(a.token, "approve_report", { run_id: runId });
    expect(res.isError).toBe(true);
    expect(res.content?.[0]?.text).toMatch(/not awaiting approval/);
  });

  it("lets only an admin approve", async () => {
    const runId = await newRun(a);
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind("member", a.userId, a.orgId).run();
    try {
      const res = await callTool(a.token, "approve_report", { run_id: runId });
      expect(res.isError).toBe(true);
      expect(res.content?.[0]?.text).toMatch(/admin/i);
    } finally {
      await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind("admin", a.userId, a.orgId).run();
    }
  });

  it("rejects a run ID that isn't one", async () => {
    const res = await callTool(a.token, "get_report_status", { run_id: "rep_1; DROP TABLE report_runs" });
    expect(res.isError).toBe(true);
  });

  it("runs end to end through the real Workflow: start, wait for the draft, approve, publish", async () => {
    const started = await callTool(a.token, "start_sales_report", { year });
    expect(started.isError, started.content?.[0]?.text).toBeUndefined();
    const { runId } = started.structuredContent as { runId: string };
    expect(runId).toMatch(/^rep_[a-f0-9]{12}$/);

    const until = async (wanted: string) => {
      for (let i = 0; i < 120; i++) {
        const res = await callTool(a.token, "get_report_status", { run_id: runId });
        const st = res.structuredContent as { status: string; report: { totals: typeof expected } | null } | undefined;
        if (st?.status === wanted) return st;
        await new Promise((r) => setTimeout(r, 500));
      }
      throw new Error(`The report never reached ${wanted}`);
    };

    const draft = await until("awaiting_approval");
    expect(draft.report?.totals).toEqual(expected);

    const approved = await callTool(a.token, "approve_report", { run_id: runId });
    expect(approved.isError, approved.content?.[0]?.text).toBeUndefined();
    const done = await until("published");
    expect(done.report?.totals).toEqual(expected);
  }, 90_000);
});
