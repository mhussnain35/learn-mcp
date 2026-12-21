/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { cleanName, processEventMessage, recordOrderEvents, webhookProblem, type EventsEnv } from "../src/events";
import { forTenant, placementFor } from "../src/router";
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

const subOf = (token: string) =>
  (JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string }).sub;

type User = { token: string; orgId: string; userId: string };
let a: User;
let b: User;
const eenv = env as unknown as EventsEnv;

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
  const { database } = await placementFor(eenv, orgId);
  return forTenant({ orgId, database }, eenv, work);
}

type Ev = { eventId: string; type: string; occurredAt: string; data: Record<string, any> };
const recent = async (user: User, args: Record<string, unknown> = {}) => {
  const res = await callTool(user.token, "list_recent_events", { limit: 50, ...args });
  expect(res.isError, res.content?.[0]?.text).toBeUndefined();
  return (res.structuredContent as { events: Ev[] }).events;
};

async function order(user: User, date: string, quantity = 1) {
  const res = await callTool(user.token, "create_order", { customer_id: "cus_001", order_date: date, items: [{ product_id: "prd_001", quantity }] });
  expect(res.isError, res.content?.[0]?.text).toBeUndefined();
  return res.structuredContent as { orderId: string; total: number };
}

/**
 * An order's events, written straight to the outbox without publishing them.
 * The delivery tests use it so the local queue can't deliver them first and
 * change what the test counts.
 */
async function plant(user: User, orderId: string, date: string) {
  await inTenant(user.orgId, (tx) =>
    recordOrderEvents(tx, user.orgId, { orderId, orderDate: date, customerId: "cus_001", customer: "Planted Traders", items: [], total: 10 }),
  );
  return { orgId: user.orgId, eventId: `evt_order_${orderId}` };
}

const calls: Array<{ url: string; headers: Record<string, string>; body: string; redirect?: string }> = [];
const fakeFetch = async (url: string, init: RequestInit) => {
  calls.push({ url, headers: init.headers as Record<string, string>, body: String(init.body), redirect: init.redirect });
  return new Response("ok", { status: 200 });
};

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "event-a@example.com");
  const two = await connectNewUser(clientId, "event-b@example.com");
  a = { token: one.token, orgId: orgOf(one.token), userId: subOf(one.token) };
  b = { token: two.token, orgId: orgOf(two.token), userId: subOf(two.token) };
  await owner(async (c) => {
    await copyDemoData(c, a.orgId);
    await copyDemoData(c, b.orgId);
  });
});

describe("webhook URLs", () => {
  it("accepts a public https host and refuses everything that could reach an internal one", () => {
    expect(webhookProblem("https://hooks.example.com/stockroom")).toBeNull();
    for (const bad of [
      "http://hooks.example.com/x",
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://10.0.0.5/x",
      "https://192.168.1.1/x",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/x",
      "https://service.internal/x",
      "https://printer.local/x",
      "https://user:pass@hooks.example.com/x",
      "https://hooks.example.com:8443/x",
      "https://intranet/x",
      "not a url",
    ]) {
      expect(webhookProblem(bad), bad).not.toBeNull();
    }
  });

  it("subscribe_events refuses them before saving anything", async () => {
    const res = await callTool(a.token, "subscribe_events", { delivery: "webhook", webhook_url: "https://169.254.169.254/x" });
    expect(res.isError).toBe(true);
    const missing = await callTool(a.token, "subscribe_events", { delivery: "webhook" });
    expect(missing.isError).toBe(true);
  });

  it("cleans the one free-text field", () => {
    expect(cleanName("Ali\n\u0000 Traders   Ltd")).toBe("Ali Traders Ltd");
    expect(cleanName("x".repeat(200))).toHaveLength(80);
  });
});

describe("emitting events", () => {
  it("create_order writes a small order.created event, and list_recent_events returns it", async () => {
    const saved = await order(a, "2026-02-03");
    const events = await recent(a, { type: "order.created" });
    const mine = events.find((e) => e.eventId === `evt_order_${saved.orderId}`)!;
    expect(mine).toBeDefined();
    expect(mine.data).toMatchObject({ orderId: saved.orderId, orderDate: "2026-02-03", totalPkr: saved.total, suggestedNextTool: "get_sales_summary" });
    // IDs and a total, a customer name, and nothing like an address or phone.
    expect(Object.keys(mine.data).sort()).toEqual(["customerName", "orderDate", "orderId", "suggestedNextTool", "totalPkr"]);
  });

  it("sends sales.threshold_reached once a month, when the month first crosses the company threshold", async () => {
    const set = await callTool(a.token, "update_company_settings", { sales_threshold: 1 });
    expect(set.isError, set.content?.[0]?.text).toBeUndefined();
    await order(a, "2026-03-04");
    await order(a, "2026-03-05");
    const march = (await recent(a, { type: "sales.threshold_reached" })).filter((e) => e.data.month === "2026-03");
    expect(march).toHaveLength(1);
    expect(march[0].eventId).toBe("evt_threshold_2026-03");
    expect(march[0].data).toMatchObject({ thresholdPkr: 1, suggestedNextTool: "generate_sales_report" });
    // Another month gets its own.
    await order(a, "2026-04-04");
    expect((await recent(a, { type: "sales.threshold_reached" })).filter((e) => e.data.month === "2026-04")).toHaveLength(1);
  });

  it("an order that is rolled back leaves no event", async () => {
    const orderId = "SO-ROLLBACK-1";
    await expect(
      inTenant(a.orgId, async (tx) => {
        await recordOrderEvents(tx, a.orgId, { orderId, orderDate: "2026-05-05", customerId: "cus_001", customer: "X", items: [], total: 5 });
        throw new Error("the order failed after the event was written");
      }),
    ).rejects.toThrow();
    expect((await recent(a)).some((e) => e.eventId === `evt_order_${orderId}`)).toBe(false);
  });

  it("saving the same order twice makes its event once", async () => {
    const made = { orderId: "SO-TWICE-1", orderDate: "2026-06-06", customerId: "cus_001", customer: "Twice", items: [], total: 9 };
    const first = await inTenant(a.orgId, (tx) => recordOrderEvents(tx, a.orgId, made));
    const second = await inTenant(a.orgId, (tx) => recordOrderEvents(tx, a.orgId, made));
    expect(first.some((e) => e.type === "order.created")).toBe(true);
    expect(second.some((e) => e.type === "order.created")).toBe(false);
  });
});

describe("delivery", () => {
  it("delivers a signed webhook to the subscribers of the same company only, and ignores a duplicate", async () => {
    calls.length = 0;
    await callTool(a.token, "subscribe_events", { delivery: "webhook", webhook_url: "https://hooks.company-a.example/in" });
    await callTool(b.token, "subscribe_events", { delivery: "webhook", webhook_url: "https://hooks.company-b.example/in" });

    const message = await plant(a, "SO-DELIVER-1", "2026-07-07");
    expect(await processEventMessage(eenv, message, fakeFetch)).toBe(1);
    const sent = calls.filter((c) => c.body.includes("SO-DELIVER-1"));
    expect(sent.map((c) => c.url)).toEqual(["https://hooks.company-a.example/in"]);
    expect(sent[0].redirect).toBe("manual");
    expect(sent[0].headers["x-stockroom-event-id"]).toBe(message.eventId);
    expect(sent[0].headers["x-stockroom-signature"]).toMatch(/^sha256=[a-f0-9]{64}$/);
    expect(calls.some((c) => c.url.includes("company-b"))).toBe(false);

    // The queue delivers at least once: the same message again does nothing.
    expect(await processEventMessage(eenv, message, fakeFetch)).toBe(0);
    expect(calls.filter((c) => c.body.includes("SO-DELIVER-1"))).toHaveLength(1);
  });

  it("a signature checks out with the secret shown at subscription", async () => {
    calls.length = 0;
    const sub = await callTool(a.token, "subscribe_events", { delivery: "webhook", webhook_url: "https://hooks.company-a.example/sig" });
    const secret = (sub.structuredContent as { signingSecret: string }).signingSecret;
    await processEventMessage(eenv, await plant(a, "SO-SIGNED-1", "2026-08-08"), fakeFetch);
    const sent = calls.find((c) => c.body.includes("SO-SIGNED-1"))!;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${sent.headers["x-stockroom-timestamp"]}.${sent.body}`));
    const hex = Array.from(new Uint8Array(mac), (x) => x.toString(16).padStart(2, "0")).join("");
    expect(sent.headers["x-stockroom-signature"]).toBe(`sha256=${hex}`);
  });

  it("a company never sees another company's events, in the fallback or in delivery", async () => {
    const planted = await plant(a, "SO-CROSS-1", "2026-09-09");
    expect((await recent(b)).some((e) => e.eventId === planted.eventId)).toBe(false);
    // Asking for company A's event as company B finds nothing and sends nothing.
    calls.length = 0;
    expect(await processEventMessage(eenv, { orgId: b.orgId, eventId: planted.eventId }, fakeFetch)).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("drops the subscription of someone who is no longer a member, and sends them nothing", async () => {
    calls.length = 0;
    await inTenant(a.orgId, (tx) =>
      tx.query(
        "INSERT INTO event_subscriptions (org_id, user_id, event_types, delivery, webhook_url, signing_secret) VALUES ($1, 'ghost-user', ARRAY['order.created'], 'webhook', 'https://ghost.example.com/x', 'secret')",
        [a.orgId],
      ),
    );
    await processEventMessage(eenv, await plant(a, "SO-GHOST-1", "2026-10-10"), fakeFetch);
    expect(calls.some((c) => c.url.includes("ghost"))).toBe(false);
    const left = await inTenant(a.orgId, (tx) => tx.query("SELECT 1 FROM event_subscriptions WHERE org_id = $1 AND user_id = 'ghost-user'", [a.orgId]));
    expect(left.rowCount).toBe(0);
  });

  it("unsubscribe_events removes your subscription", async () => {
    const res = await callTool(a.token, "unsubscribe_events", {});
    expect(res.structuredContent).toEqual({ removed: true });
    const again = await callTool(a.token, "unsubscribe_events", {});
    expect(again.structuredContent).toEqual({ removed: false });
  });
});

// Leave the shared database as we found it: other test files count the companies that have settings.
afterAll(async () => {
  for (const org of [a.orgId, b.orgId]) {
    await owner(async (c) => {
      await c.query("SELECT set_config('app.tenant_id', $1, false)", [org]);
      await c.query("DELETE FROM company_settings WHERE org_id = $1", [org]);
    });
  }
});
