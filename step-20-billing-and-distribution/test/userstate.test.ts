/// <reference types="@cloudflare/vitest-plugin/types" />
import { env, exports } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { draftOrderId } from "../src/draft";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";
import { DRAFT_TTL_MS, RATE_LIMIT } from "../src/user-state";
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

const namespace = (exports as unknown as { UserState: DurableObjectNamespace<UserState> }).UserState;
const stub = (name: string) => namespace.getByName(name);

let a: { token: string; orgId: string };
let b: { token: string; orgId: string };

async function seed(orgId: string) {
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await copyDemoData(db, orgId);
  } finally {
    await db.end();
  }
}

const sumLines = (t?: string) => t ?? "";

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "draft-a@example.com");
  const two = await connectNewUser(clientId, "draft-b@example.com");
  a = { token: one.token, orgId: orgOf(one.token) };
  b = { token: two.token, orgId: orgOf(two.token) };
  await seed(a.orgId);
  await seed(b.orgId);
});

describe("object names", () => {
  it("come from the verified company and user, so the same user ID in two companies never shares an object", () => {
    expect(tenantObjectName({ orgId: "orgA", userId: "u1" })).toBe("org:orgA:user:u1");
    expect(tenantObjectName({ orgId: "orgB", userId: "u1" })).not.toBe(tenantObjectName({ orgId: "orgA", userId: "u1" }));
  });

  it("two objects hold separate drafts", async () => {
    await stub("org:t1:user:u").addItem({ productId: "prd_001", quantity: 1 });
    expect(await stub("org:t2:user:u").getDraft()).toBeNull();
  });
});

describe("draft order tools", () => {
  it("builds a draft over several calls, keeps it between calls, and submits it once", async () => {
    const first = await callTool(a.token, "add_to_draft", { product_id: "prd_001", quantity: 2, customer_id: "cus_003" });
    expect(first.isError, first.content?.[0]?.text).toBeUndefined();
    const second = await callTool(a.token, "add_to_draft", { product_id: "prd_004", quantity: 1, notes: "deliver friday" });
    expect(second.isError, second.content?.[0]?.text).toBeUndefined();
    const again = await callTool(a.token, "add_to_draft", { product_id: "prd_001", quantity: 3 });
    const view = again.structuredContent as { items: Array<{ productId: string; quantity: number }>; customerId: string; notes: string; estimatedTotal: number };
    expect(view.items.find((i) => i.productId === "prd_001")?.quantity).toBe(5);
    expect(view.items).toHaveLength(2);
    expect(view.customerId).toBe("cus_003");
    expect(view.notes).toBe("deliver friday");

    const viewed = await callTool(a.token, "view_draft");
    expect((viewed.structuredContent as { estimatedTotal: number }).estimatedTotal).toBe(view.estimatedTotal);

    const submitted = await callTool(a.token, "submit_draft");
    expect(submitted.isError, submitted.content?.[0]?.text).toBeUndefined();
    const order = submitted.structuredContent as { orderId: string; total: number; items: unknown[] };
    expect(order.items).toHaveLength(2);
    expect(order.total).toBe(view.estimatedTotal);

    // The draft is gone, and submitting again has nothing to save.
    expect(((await callTool(a.token, "view_draft")).structuredContent as { items: unknown[] }).items).toHaveLength(0);
    const empty = await callTool(a.token, "submit_draft");
    expect(empty.isError).toBe(true);
    expect(sumLines(empty.content?.[0]?.text)).toContain("empty");

    // The order is really saved.
    const listed = await callTool(a.token, "list_orders", { limit: 5 });
    const orders = (listed.structuredContent as { orders: Array<{ orderId: string }> }).orders;
    expect(orders.some((o) => o.orderId === order.orderId)).toBe(true);
  });

  it("a retry of the same draft returns the saved order and never saves a second one", async () => {
    const user = { orgId: a.orgId, userId: "retry-user" };
    const objectName = tenantObjectName(user);
    const draft = await stub(objectName).addItem({ productId: "prd_002", quantity: 4 }, { customerId: "cus_001" });
    const today = new Date().toISOString().slice(0, 10);
    const orderId = draftOrderId(draft, today);
    expect(draftOrderId(draft, today)).toBe(orderId); // deterministic

    const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
    db.on("error", () => {});
    await db.connect();
    try {
      const { createOrder } = await import("../src/orders");
      await db.query("SELECT set_config('app.tenant_id', $1, false)", [a.orgId]);
      const input = { customer_id: "cus_001", order_date: today, items: [{ product_id: "prd_002", quantity: 4 }] };
      const one = await createOrder(db, a.orgId, input, orderId);
      const two = await createOrder(db, a.orgId, input, orderId);
      expect(two).toEqual(one);
      const count = await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id = $2", [a.orgId, orderId]);
      expect(count.rows[0].n).toBe(1);
    } finally {
      await db.end();
    }
  });

  it("refuses unknown products and customers, and a draft with no customer", async () => {
    expect((await callTool(a.token, "add_to_draft", { product_id: "prd_nope", quantity: 1 })).isError).toBe(true);
    expect((await callTool(a.token, "add_to_draft", { product_id: "prd_001", quantity: 1, customer_id: "cus_nope" })).isError).toBe(true);
    await callTool(a.token, "add_to_draft", { product_id: "prd_001", quantity: 1 });
    const noCustomer = await callTool(a.token, "submit_draft");
    expect(noCustomer.isError).toBe(true);
    expect(sumLines(noCustomer.content?.[0]?.text)).toContain("no customer");
    expect((await callTool(a.token, "clear_draft")).structuredContent).toEqual({ cleared: true });
    expect((await callTool(a.token, "clear_draft")).structuredContent).toEqual({ cleared: false });
  });

  it("keeps each user's draft to themselves", async () => {
    await callTool(a.token, "add_to_draft", { product_id: "prd_003", quantity: 7, customer_id: "cus_002" });
    const other = await callTool(b.token, "view_draft");
    expect((other.structuredContent as { items: unknown[] }).items).toHaveLength(0);
    await callTool(a.token, "clear_draft");
  });
});

describe("write rate limit", () => {
  it("lets exactly 20 of 30 truly simultaneous calls through", async () => {
    const calls = await Promise.all(Array.from({ length: 30 }, () => stub("org:rate:user:parallel").checkRate()));
    expect(calls.filter((c) => c.allowed)).toHaveLength(RATE_LIMIT.max);
    expect(calls.filter((c) => !c.allowed)).toHaveLength(30 - RATE_LIMIT.max);
  });

  it("says how many seconds to wait, and the window slides", async () => {
    const s = stub("org:rate:user:slide");
    const t0 = 1_000_000;
    for (let i = 0; i < RATE_LIMIT.max; i++) expect((await s.checkRate(t0 + i)).allowed).toBe(true);
    const blocked = await s.checkRate(t0 + 30_000);
    expect(blocked).toEqual({ allowed: false, retryAfterSeconds: 30 });
    expect((await s.checkRate(t0 + RATE_LIMIT.windowMs + RATE_LIMIT.max)).allowed).toBe(true);
  });

  it("returns a RATE_LIMITED error from a write tool, and read tools stay free", async () => {
    const name = tenantObjectName({ orgId: b.orgId, userId: orgOfUser(b.token) });
    // Use up the user's calls straight in their object, then call a real tool.
    const s = stub(name);
    for (let i = 0; i < RATE_LIMIT.max; i++) await s.checkRate();
    const blocked = await callTool(b.token, "clear_draft");
    expect(blocked.isError).toBe(true);
    expect(sumLines(blocked.content?.[0]?.text)).toMatch(/RATE_LIMITED.*Wait \d+ seconds/);
    expect((await callTool(b.token, "view_draft")).isError).toBeUndefined();
  });
});

describe("stale drafts", () => {
  it("an alarm deletes a draft left for 24 hours, and keeps a fresh one", async () => {
    const s = stub("org:alarm:user:stale");
    const t0 = Date.now(); // a real time, so the alarm is set in the future
    await s.addItem({ productId: "prd_001", quantity: 1 }, {}, t0);
    expect(await s.expireStaleDraft(t0 + DRAFT_TTL_MS - 1)).toBe(false);
    expect(await s.getDraft()).not.toBeNull();
    expect(await s.expireStaleDraft(t0 + DRAFT_TTL_MS)).toBe(true);
    expect(await s.getDraft()).toBeNull();
  });
});

/** The user ID inside a test token (the sub claim). */
function orgOfUser(token: string): string {
  const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return payload.sub as string;
}
