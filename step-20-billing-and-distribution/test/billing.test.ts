/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import {
  applyStripeEvent,
  createCheckout,
  planStillAllowsHeavyWork,
  readPlan,
  verifyStripeSignature,
  type BillingEnv,
} from "../src/billing";
import type { PlanLimits } from "../src/company-usage";
import { HEADER, parseImportCsv, processImportMessage } from "../src/imports";
import type { TenantContext } from "../src/tenant";
import { companyUsage } from "../src/user-state-client";
import { callTool, connectNewUser, orgOf, registerClient, setPlanFor } from "./helpers";

/**
 * Billing attack tests (step 20). Stripe is never called: fetch is replaced
 * where a Checkout session would be made, and webhooks are signed here with
 * the test secret, exactly as Stripe would sign them.
 */
const billingEnv = env as unknown as BillingEnv;
const subOf = (token: string) => (JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string }).sub;

type Who = { token: string; orgId: string; userId: string };
let a: Who; // company A: Free, admin
let b: Who; // company B: Free, admin

async function admin<T>(work: (c: Client) => Promise<T>): Promise<T> {
  const db = new Client({ connectionString: env.ADMIN_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}
const planOf = async (orgId: string) => (await readPlan(billingEnv, orgId)).plan_id;
const tenantOf = (w: Who, role: "admin" | "member" = "admin"): TenantContext =>
  ({ orgId: w.orgId, userId: w.userId, role, requestId: "test", database: "shared" }) as unknown as TenantContext;

/** Make a Checkout session for a company as its admin, with Stripe's answer faked. */
async function checkoutFor(who: Who, plan: "pro" | "team", sessionId: string) {
  const fake = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    Response.json({ id: sessionId, url: `https://checkout.stripe.com/c/pay/${sessionId}` }),
  );
  try {
    return await createCheckout(tenantOf(who), billingEnv, plan);
  } finally {
    fake.mockRestore();
  }
}

let counter = 1000;
const event = (type: string, object: Record<string, unknown>, created: number, id = `evt_${++counter}`) =>
  ({ id, type, created, data: { object } });
const completed = (sessionId: string, extra: Record<string, unknown> = {}) => ({
  id: sessionId, mode: "subscription", payment_status: "paid", customer: `cus_${sessionId}`, subscription: `sub_${sessionId}`, ...extra,
});

async function sign(body: string, secret = env.STRIPE_WEBHOOK_SECRET, t = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`));
  return `t=${t},v1=${Array.from(new Uint8Array(mac), (x) => x.toString(16).padStart(2, "0")).join("")}`;
}
async function post(body: string, header: string | null) {
  return SELF.fetch("http://localhost/stripe/webhook", { method: "POST", body, headers: header ? { "stripe-signature": header } : {} });
}

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "billing-a@example.com", "free");
  const two = await connectNewUser(clientId, "billing-b@example.com", "free");
  a = { token: one.token, orgId: orgOf(one.token), userId: subOf(one.token) };
  b = { token: two.token, orgId: orgOf(two.token), userId: subOf(two.token) };
  await admin(async (c) => {
    await copyDemoData(c, a.orgId);
    await copyDemoData(c, b.orgId);
  });
});

afterEach(() => vi.restoreAllMocks());

describe("the plans", () => {
  it("are three, stored in Neon, and a new company is on Free", async () => {
    const { rows } = await admin((c) => c.query("SELECT plan_id FROM plans ORDER BY rank"));
    expect(rows.map((r) => r.plan_id)).toEqual(["free", "pro", "team"]);
    expect(await planOf(a.orgId)).toBe("free");
    expect(await planOf("org_that_never_existed")).toBe("free");
  });

  it("can't be changed by the connector role (no INSERT or UPDATE on plans)", async () => {
    const { rows } = await admin((c) =>
      c.query("SELECT has_table_privilege('stockroom_app', 'public.plans', 'INSERT') AS i, has_table_privilege('stockroom_app', 'public.plans', 'UPDATE') AS u"),
    );
    expect(rows[0]).toEqual({ i: false, u: false });
  });
});

describe("upgrading", () => {
  it("is refused for a company member who is not an admin, before Stripe is asked", async () => {
    const stripe = vi.spyOn(globalThis, "fetch");
    await expect(createCheckout(tenantOf(a, "member"), billingEnv, "pro")).rejects.toThrow(/403 Forbidden.*admins only/);
    expect(stripe).not.toHaveBeenCalled();
    const rows = await admin((c) => c.query("SELECT count(*)::int AS n FROM billing_refs WHERE company = $1", [a.orgId]));
    expect(rows.rows[0].n).toBe(0);
  });

  it("is refused by the tool for a demoted member", async () => {
    await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind("member", a.userId, a.orgId).run();
    try {
      const res = await callTool(a.token, "upgrade_plan", { plan: "pro" });
      expect(res.isError).toBe(true);
      expect(res.content?.[0]?.text).toMatch(/admin/i);
      expect(planOf(a.orgId)).resolves.toBe("free");
    } finally {
      await env.AUTH_DB.prepare('UPDATE "member" SET "role" = ? WHERE "userId" = ? AND "organizationId" = ?').bind("admin", a.userId, a.orgId).run();
    }
  });

  it("records the Stripe session against the company that asked, and never changes the plan itself", async () => {
    const made = await checkoutFor(a, "pro", "cs_test_record_a");
    expect(made.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const { rows } = await admin((c) => c.query("SELECT company, user_id, plan_id FROM billing_refs WHERE ref = 'cs_test_record_a'"));
    expect(rows[0]).toEqual({ company: a.orgId, user_id: a.userId, plan_id: "pro" });
    expect(await planOf(a.orgId)).toBe("free"); // only Stripe's webhook changes it
  });

  it("takes the price from the plans table, never from the caller", async () => {
    const fake = vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "cs_test_price", url: "https://checkout.stripe.com/c/pay/cs_test_price" }));
    await createCheckout(tenantOf(a), billingEnv, "team");
    const sent = String((fake.mock.calls[0][1] as RequestInit).body);
    expect(sent).toContain("unit_amount%5D=9900");
    expect(sent).toContain("mode=subscription");
  });
});

describe("the webhook", () => {
  it("refuses a missing, wrong or old signature, and applies nothing", async () => {
    const body = JSON.stringify(event("checkout.session.completed", completed("cs_test_nosig"), 1));
    expect((await post(body, null)).status).toBe(400);
    expect((await post(body, await sign(body, "whsec_someone_else"))).status).toBe(400);
    expect((await post(body, await sign(body, env.STRIPE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600))).status).toBe(400);
    // The signature covers the exact bytes: one changed byte fails it.
    expect((await post(`${body} `, await sign(body))).status).toBe(400);
    expect(await verifyStripeSignature(body, await sign(body), "")).toBe(false);
  });

  it("upgrades the company the SERVER recorded, even when metadata names another company", async () => {
    await checkoutFor(a, "pro", "cs_test_a_pays");
    const evt = event("checkout.session.completed", completed("cs_test_a_pays", { metadata: { org_id: b.orgId, plan: "team" }, client_reference_id: b.orgId }), 5000);
    const body = JSON.stringify(evt);
    const res = await post(body, await sign(body));
    expect(res.status).toBe(200);
    expect(await planOf(a.orgId)).toBe("pro"); // the plan the server recorded, not the metadata's "team"
    expect(await planOf(b.orgId)).toBe("free"); // metadata can't reach company B
  });

  it("ignores a session the server never recorded", async () => {
    const outcome = await applyStripeEvent(billingEnv, event("checkout.session.completed", completed("cs_test_forged", { metadata: { org_id: b.orgId } }), 6000));
    expect(outcome).toBe("unknown_company");
    expect(await planOf(b.orgId)).toBe("free");
  });

  it("does not upgrade for an unpaid session", async () => {
    await checkoutFor(b, "team", "cs_test_unpaid");
    const outcome = await applyStripeEvent(billingEnv, event("checkout.session.completed", completed("cs_test_unpaid", { payment_status: "unpaid" }), 7000));
    expect(outcome).toBe("ignored");
    expect(await planOf(b.orgId)).toBe("free");
  });

  it("changes the plan once when the same event arrives twice", async () => {
    await checkoutFor(b, "team", "cs_test_twice");
    const evt = event("checkout.session.completed", completed("cs_test_twice"), 8000, "evt_twice");
    expect(await applyStripeEvent(billingEnv, evt)).toBe("applied");
    expect(await applyStripeEvent(billingEnv, evt)).toBe("duplicate");
    expect(await planOf(b.orgId)).toBe("team");
    const seen = await admin((c) => c.query("SELECT count(*)::int AS n FROM stripe_events WHERE event_id = 'evt_twice'"));
    expect(seen.rows[0].n).toBe(1);
  });

  it("ignores an older event that arrives after a newer one", async () => {
    // B is on Team from the test above (last event at 8000). A cancellation at 9000 drops it to Free.
    const cancel = event("customer.subscription.deleted", { id: "sub_cs_test_twice", customer: "cus_cs_test_twice" }, 9000);
    expect(await applyStripeEvent(billingEnv, cancel)).toBe("applied");
    expect(await planOf(b.orgId)).toBe("free");

    // A late, older "payment completed" (created 8500) must not bring the plan back.
    await checkoutFor(b, "pro", "cs_test_late");
    const late = event("checkout.session.completed", completed("cs_test_late"), 8500);
    expect(await applyStripeEvent(billingEnv, late)).toBe("stale");
    expect(await planOf(b.orgId)).toBe("free");
  });

  it("finds a subscription's company from the stored subscription, not from the event", async () => {
    // Company A's subscription was stored when its payment was applied. An event naming it with B's metadata still only touches A.
    const cancel = event("customer.subscription.updated", { id: "sub_cs_test_a_pays", status: "canceled", metadata: { org_id: b.orgId } }, 10_000);
    expect(await applyStripeEvent(billingEnv, cancel)).toBe("applied");
    expect(await planOf(a.orgId)).toBe("free");
  });

  it("is found through ONE narrow lookup: the connector can't read other companies' billing rows", async () => {
    const asConnector = new Client({ connectionString: (env.HYPERDRIVE as { connectionString: string }).connectionString });
    asConnector.on("error", () => {});
    await asConnector.connect();
    try {
      await asConnector.query("BEGIN");
      await asConnector.query("SELECT set_config('app.tenant_id', $1, true)", [b.orgId]);
      const own = await asConnector.query("SELECT ref FROM billing_refs");
      expect(own.rows.every((r) => r.ref !== "cs_test_a_pays")).toBe(true); // A's rows are hidden from B
      const direct = await asConnector.query("SELECT company_for_stripe_ref('cs_test_a_pays') AS org");
      expect(direct.rows[0].org).toBe(a.orgId); // the lookup returns only the company, nothing else
      await asConnector.query("ROLLBACK");
    } finally {
      await asConnector.end();
    }
  });
});

describe("the limits", () => {
  const limits = (calls: number, heavy = 0): PlanLimits => ({ planId: "free", monthlyCalls: calls, monthlyHeavy: heavy });

  it("hold when 20 tool calls arrive at once", async () => {
    const usage = companyUsage({ orgId: "org_concurrency_test", userId: "u" });
    const results = await Promise.all(Array.from({ length: 20 }, () => usage.consume(limits(7), false)));
    expect(results.filter((r) => r.allowed)).toHaveLength(7);
    expect(results.filter((r) => !r.allowed)).toHaveLength(13);
    expect((await usage.usage()).calls).toBe(7);
  });

  it("count heavy runs apart, and start again in a new month", async () => {
    const usage = companyUsage({ orgId: "org_period_test", userId: "u" });
    const t = Date.UTC(2026, 11, 20);
    expect((await usage.consume(limits(10, 1), true, t)).allowed).toBe(true);
    expect(await usage.consume(limits(10, 1), true, t)).toMatchObject({ allowed: false, reason: "heavy" });
    expect((await usage.consume(limits(10, 1), false, t)).allowed).toBe(true); // a light call still fits
    expect((await usage.consume(limits(10, 1), true, Date.UTC(2027, 0, 2))).allowed).toBe(true); // next month
  });

  it("are one count per company: another company's usage can't touch it", async () => {
    const one = companyUsage({ orgId: "org_one", userId: "u" });
    const two = companyUsage({ orgId: "org_two", userId: "u" });
    await one.consume(limits(3), false);
    expect((await two.usage()).calls).toBe(0);
  });

  it("stop a Free company's report or import tool call, with a clear message and an upgrade path", async () => {
    const res = await callTool(a.token, "bulk_import_orders", { csv: `${HEADER.join(",")}\ncus_001,prd_001,1,2026-02-01` });
    expect(res.isError).toBe(true);
    const text = String(res.content?.[0]?.text);
    expect(text).toMatch(/PLAN_LIMIT/);
    expect(text).toMatch(/not included in its Free plan/);
    expect(text).toMatch(/upgrade_plan/); // the admin is told how to upgrade
    expect(text).toMatch(/Do not retry/);
  });

  it("stop everything but billing once a company's calls are used up, and still answer get_my_plan", async () => {
    const orgId = (await (async () => {
      const clientId = await registerClient();
      const user = await connectNewUser(clientId, "billing-limit@example.com", "free");
      return { token: user.token, orgId: orgOf(user.token) };
    })());
    // Use the 200 Free calls up directly on the company's own object.
    const usage = companyUsage({ orgId: orgId.orgId, userId: "u" });
    for (let i = 0; i < 200; i++) await usage.consume(limits(200), false);
    const blocked = await callTool(orgId.token, "list_orders", {});
    expect(blocked.isError).toBe(true);
    expect(String(blocked.content?.[0]?.text)).toMatch(/PLAN_LIMIT: this company has used all 200 tool calls/);
    const plan = await callTool(orgId.token, "get_my_plan", {});
    expect(plan.isError).toBeUndefined();
    expect(plan.structuredContent).toMatchObject({ plan: "free", calls: { used: 200, limit: 200 }, canUpgrade: true });
  });
});

describe("get_my_plan", () => {
  it("shows plan, usage and no checkout (no URL in the widget data)", async () => {
    const res = await callTool(b.token, "get_my_plan", {});
    expect(res.isError).toBeUndefined();
    expect(res.structuredContent).toMatchObject({ plan: "free", heavy: { limit: 0 } });
    expect(JSON.stringify(res.structuredContent)).not.toMatch(/stripe\.com/);
  });
});

describe("cancellation while work is queued", () => {
  it("stops an import at its next run-time check", async () => {
    await setPlanFor(a.orgId, "team");
    await companyUsage({ orgId: a.orgId, userId: "u" }).forgetPlan();
    const csv = `${HEADER.join(",")}\ncus_001,prd_001,1,2026-03-01\ncus_002,prd_002,1,2026-03-02`;
    const started = await callTool(a.token, "bulk_import_orders", { csv });
    expect(started.isError, String(started.content?.[0]?.text)).toBeUndefined();
    const importId = (started.structuredContent as { importId: string }).importId;

    // The company cancels (Stripe's webhook puts it back on Free) before the queue runs.
    await setPlanFor(a.orgId, "free");
    expect(await planStillAllowsHeavyWork(billingEnv, a.orgId)).toBe(false);
    const message = { envelope: { orgId: a.orgId, userId: a.userId, requestId: "test" }, importId, rows: parseImportCsv(csv) };
    expect(await processImportMessage(env as never, message)).toBe("refused");
    const saved = await admin((c) => c.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id LIKE $2", [a.orgId, `IMP-${importId.slice(4).toUpperCase()}-R%`]));
    expect(saved.rows[0].n).toBe(0);
  });
});
