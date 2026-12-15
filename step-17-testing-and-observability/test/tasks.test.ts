/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import type { WorkflowStep } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { forTenant, placementFor } from "../src/router";
import { CONFIRM_EVENT, createRun, newRunId, reportWorkflow, runSalesReport, type ReportEnv } from "../src/sales-report";
import { CONFIRM_KEY, TASKS_EXTENSION, clientSupportsTasks } from "../src/tasks";
import { callMcp, callTool, connectNewUser, orgOf, registerClient } from "./helpers";

const subOf = (token: string) =>
  (JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string }).sub;

type User = { token: string; orgId: string; userId: string };
let a: User;
let b: User;
let year: number;
let revenue: number;
const renv = env as unknown as ReportEnv;

const CAPS = { "io.modelcontextprotocol/clientCapabilities": { extensions: { [TASKS_EXTENSION]: {} } } };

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

type Rpc = { status: number; body: { result?: Record<string, any>; error?: { code: number; message: string } } };
const rpc = (user: User, method: string, params: Record<string, unknown>) =>
  callMcp(user.token, method, params) as unknown as Promise<Rpc>;

/** Start a report as a task, the way a client that supports Tasks does. */
async function startTask(user: User, args: Record<string, unknown>) {
  const { body } = await rpc(user, "tools/call", { name: "generate_sales_report", arguments: args, _meta: CAPS });
  expect(body.error, JSON.stringify(body.error)).toBeUndefined();
  return body.result as Record<string, any>;
}

const getTask = async (user: User, taskId: string) => (await rpc(user, "tasks/get", { taskId })).body;

async function until(user: User, taskId: string, status: string) {
  for (let i = 0; i < 160; i++) {
    const { result } = await getTask(user, taskId);
    if (result?.status === status) return result;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`The task never reached ${status}`);
}

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "task-a@example.com");
  const two = await connectNewUser(clientId, "task-b@example.com");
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
    const t = await tx.query<{ revenue: string }>(
      `SELECT round(sum(oi.quantity * oi.unit_price), 2) AS revenue FROM orders o
         JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2`,
      [a.orgId, year],
    );
    revenue = Number(t.rows[0].revenue);
  });
});

describe("opting in", () => {
  it("sees the extension in the request's capabilities, and nowhere else", () => {
    expect(clientSupportsTasks({ params: { _meta: CAPS } })).toBe(true);
    expect(clientSupportsTasks({ params: { _meta: {} } })).toBe(false);
    expect(clientSupportsTasks({ params: { arguments: { [TASKS_EXTENSION]: {} } } })).toBe(false);
    expect(clientSupportsTasks({})).toBe(false);
  });

  it("without the extension, generate_sales_report is a normal tool that returns the run ID (the fallback)", async () => {
    const res = await callTool(a.token, "generate_sales_report", { year });
    expect(res.isError, res.content?.[0]?.text).toBeUndefined();
    expect(res.structuredContent).toMatchObject({ status: "queued", years: 1 });
    const { runId, taskId } = res.structuredContent as { runId: string; taskId: string };
    expect(taskId).toBe(runId);
    const status = await callTool(a.token, "get_report_status", { run_id: runId });
    expect(status.structuredContent).toMatchObject({ runId, years: 1 });
  });

  it("says in server/discover that it has the extension, when the server answers that method", async () => {
    const { body } = await callMcp(a.token, "server/discover", {});
    const caps = (body.result as { capabilities?: { extensions?: Record<string, unknown> } } | undefined)?.capabilities;
    if (caps) expect(caps.extensions).toHaveProperty(TASKS_EXTENSION);
  });
});

describe("a report as a task", () => {
  it("returns a handle at once, then follows the run to completed with the report as its result", async () => {
    const created = await startTask(a, { year });
    expect(created).toMatchObject({ resultType: "task", status: "working", pollIntervalMs: 2000 });
    expect(created.taskId).toMatch(/^rep_[a-f0-9]{12}$/);

    // The draft is ready, but an admin still has to approve it: the task is still working.
    for (let i = 0; i < 160; i++) {
      const { result } = await getTask(a, created.taskId);
      if (result?.statusMessage?.includes("approve_report")) {
        expect(result).toMatchObject({ resultType: "complete", status: "working" });
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    const approved = await callTool(a.token, "approve_report", { run_id: created.taskId });
    expect(approved.isError, approved.content?.[0]?.text).toBeUndefined();

    const done = await until(a, created.taskId, "completed");
    expect(done.result.structuredContent.report.totals.revenue).toBe(revenue);
    expect(done).toMatchObject({ resultType: "complete", taskId: created.taskId });
  }, 90_000);

  it("asks the user to confirm a report over more than one year, and runs it on yes", async () => {
    const created = await startTask(a, { year, years: 2 });
    const waiting = await until(a, created.taskId, "input_required");
    const question = waiting.inputRequests[CONFIRM_KEY];
    expect(question.method).toBe("elicitation/create");
    expect(question.params.message).toMatch(/2 years/);
    expect(question.params.requestedSchema.properties.confirm.type).toBe("boolean");

    const answered = await rpc(a, "tasks/update", {
      taskId: created.taskId,
      inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } },
    });
    expect(answered.body.result).toMatchObject({ resultType: "complete" });
    // Past the question: the report runs and then waits for approval, like any other.
    for (let i = 0; i < 160; i++) {
      const { result } = await getTask(a, created.taskId);
      if (result?.statusMessage?.includes("approve_report")) return;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new Error("the confirmed report never reached the approval step");
  }, 90_000);

  it("cancels the task when the user says no", async () => {
    const created = await startTask(a, { year, years: 3 });
    await until(a, created.taskId, "input_required");
    await rpc(a, "tasks/update", {
      taskId: created.taskId,
      inputResponses: { [CONFIRM_KEY]: { action: "decline" } },
    });
    const done = await until(a, created.taskId, "cancelled");
    expect(done.statusMessage).toMatch(/declined/);
  }, 90_000);

  it("cancelling a task terminates its Workflow run", async () => {
    const created = await startTask(a, { year, years: 2 });
    await until(a, created.taskId, "input_required");
    const res = await rpc(a, "tasks/cancel", { taskId: created.taskId });
    expect(res.body.result).toMatchObject({ resultType: "complete" });
    expect((await until(a, created.taskId, "cancelled")).status).toBe("cancelled");
    let workflow = "";
    for (let i = 0; i < 40 && workflow !== "terminated"; i++) {
      workflow = (await (await reportWorkflow().get(created.taskId)).status()).status;
      if (workflow !== "terminated") await new Promise((r) => setTimeout(r, 250));
    }
    expect(workflow).toBe("terminated");
  }, 60_000);

  it("rejects bad arguments instead of starting anything", async () => {
    const { body } = await rpc(a, "tools/call", { name: "generate_sales_report", arguments: { year: "last year" }, _meta: CAPS });
    expect(body.error?.code).toBe(-32602);
  });
});

describe("tenant isolation", () => {
  it("refuses another company's task ID in tasks/get, tasks/update and tasks/cancel, like one that never existed", async () => {
    const created = await startTask(a, { year, years: 2 });
    await until(a, created.taskId, "input_required");
    const never = "rep_000000000000";
    for (const [method, extra] of [
      ["tasks/get", {}],
      ["tasks/update", { inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } } }],
      ["tasks/cancel", {}],
    ] as const) {
      const foreign = await rpc(b, method, { taskId: created.taskId, ...extra });
      const missing = await rpc(b, method, { taskId: never, ...extra });
      expect(foreign.body.error, method).toEqual(missing.body.error);
      expect(foreign.body.error?.message, method).toBe("Task not found.");
    }
    // Nothing changed for company A: the task is still waiting for its answer.
    expect((await getTask(a, created.taskId)).result?.status).toBe("input_required");
  }, 60_000);

  it("won't take a task ID that isn't one", async () => {
    const res = await rpc(a, "tasks/get", { taskId: "rep_1; DROP TABLE report_runs" });
    expect(res.body.error?.message).toBe("Task not found.");
  });
});

describe("authority at run time", () => {
  /** A stand-in for the Workflows runtime, like step 13's tests use. */
  function fakeStep(onWait: () => Promise<unknown>) {
    const names: string[] = [];
    const step = {
      async do(name: string, a1: unknown, a2?: unknown) {
        names.push(name);
        return (typeof a1 === "function" ? a1 : (a2 as () => Promise<unknown>))();
      },
      async waitForEvent(name: string, options: { type: string }) {
        names.push(name);
        expect(options.type).toBe(CONFIRM_EVENT);
        return { payload: await onWait(), timestamp: new Date(), type: options.type };
      },
    } as unknown as WorkflowStep;
    return { step, names };
  }

  const runFor = async (user: User, years: number) => {
    const runId = newRunId();
    await inTenant(user.orgId, (tx) => createRun(tx, user.orgId, user.userId, runId, year, years));
    return runId;
  };
  const statusOf = (user: User, runId: string) =>
    inTenant(user.orgId, async (tx) => (await tx.query("SELECT status, refusal_reason FROM report_runs WHERE org_id = $1 AND run_id = $2", [user.orgId, runId])).rows[0]);

  it("cancels a task whose user was removed while it waited for the answer", async () => {
    const runId = await runFor(b, 2);
    const member = await env.AUTH_DB.prepare('SELECT "id", "role", "createdAt" FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(b.userId, b.orgId).first<{ id: string; role: string; createdAt: string }>();
    // The user is removed while the task waits in input_required; their yes arrives afterwards.
    const fake = fakeStep(async () => {
      await env.AUTH_DB.prepare('DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?').bind(b.userId, b.orgId).run();
      return { userId: b.userId, accept: true };
    });
    try {
      const result = await runSalesReport(renv, { envelope: { orgId: b.orgId, userId: b.userId, requestId: "t" }, runId, year, years: 2 }, fake.step);
      expect(result.status).toBe("cancelled");
      expect(fake.names).not.toContain("read-sales-page-1");
      expect(await statusOf(b, runId)).toMatchObject({ status: "cancelled" });
      expect((await statusOf(b, runId)).refusal_reason).toMatch(/no longer a member/);
    } finally {
      await env.AUTH_DB.prepare('INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, ?, ?)')
        .bind(member!.id, b.orgId, b.userId, member!.role, member!.createdAt).run();
    }
  });

  it("cancels when the answer came from someone other than the user who started the task", async () => {
    const runId = await runFor(a, 2);
    const fake = fakeStep(async () => ({ userId: "someone-else", accept: true }));
    const result = await runSalesReport(renv, { envelope: { orgId: a.orgId, userId: a.userId, requestId: "t" }, runId, year, years: 2 }, fake.step);
    expect(result.status).toBe("cancelled");
    expect((await statusOf(a, runId)).refusal_reason).toMatch(/did not come from the user who started/);
  });

  it("cancels a large report nobody confirmed in time", async () => {
    const runId = await runFor(a, 2);
    const fake = fakeStep(async () => { throw new Error("timed out"); });
    const result = await runSalesReport(renv, { envelope: { orgId: a.orgId, userId: a.userId, requestId: "t" }, runId, year, years: 2 }, fake.step);
    expect(result.status).toBe("cancelled");
    expect((await statusOf(a, runId)).refusal_reason).toMatch(/not confirmed in time/);
  });
});
