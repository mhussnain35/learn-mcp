/// <reference types="@cloudflare/vitest-plugin/types" />
import { env, exports } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { seedInventory } from "../db/seed-inventory";
import { createPurchaseOrder } from "../src/inventory";
import { draftPoId } from "../src/po-draft";
import { tenantObjectName } from "../src/tenant";
import type { UserState } from "../src/user-state";
import { DRAFT_TTL_MS, RATE_LIMIT } from "../src/user-state";
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

const namespace = (exports as unknown as { UserState: DurableObjectNamespace<UserState> }).UserState;
const stub = (name: string) => namespace.getByName(name);

let a: { token: string; orgId: string };
let b: { token: string; orgId: string };

async function seed(orgId: string, variant: "a" | "b") {
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await seedInventory(db, orgId, variant);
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
  await seed(a.orgId, "a");
  await seed(b.orgId, "b");
});

describe("object names", () => {
  it("come from the verified company and user, so the same user ID in two companies never shares an object", () => {
    expect(tenantObjectName({ orgId: "orgA", userId: "u1" })).toBe("org:orgA:user:u1");
    expect(tenantObjectName({ orgId: "orgB", userId: "u1" })).not.toBe(tenantObjectName({ orgId: "orgA", userId: "u1" }));
  });

  it("two objects hold separate drafts", async () => {
    await stub("org:t1:user:u").addItem({ itemId: "itm_001", quantity: 1 });
    expect(await stub("org:t2:user:u").getDraft()).toBeNull();
  });
});

describe("purchase-order draft tools", () => {
  it("builds a draft over several calls, keeps it between calls, and submits it once", async () => {
    const first = await callTool(a.token, "add_to_po_draft", { item_id: "itm_001", quantity: 100 });
    expect(first.isError, first.content?.[0]?.text).toBeUndefined();
    const second = await callTool(a.token, "add_to_po_draft", { item_id: "itm_004", quantity: 20, notes: "deliver friday" });
    expect(second.isError, second.content?.[0]?.text).toBeUndefined();
    const again = await callTool(a.token, "add_to_po_draft", { item_id: "itm_001", quantity: 50 });
    const view = again.structuredContent as { items: Array<{ itemId: string; quantity: number }>; supplierId: string; notes: string; estimatedTotal: number };
    expect(view.items.find((i) => i.itemId === "itm_001")?.quantity).toBe(150);
    expect(view.items).toHaveLength(2);
    expect(view.supplierId).toBe("sup_001");
    expect(view.notes).toBe("deliver friday");

    const viewed = await callTool(a.token, "view_po_draft");
    expect((viewed.structuredContent as { estimatedTotal: number }).estimatedTotal).toBe(view.estimatedTotal);

    const submitted = await callTool(a.token, "submit_po_draft");
    expect(submitted.isError, submitted.content?.[0]?.text).toBeUndefined();
    const po = submitted.structuredContent as { poId: string; total: number; lines: unknown[]; status: string };
    expect(po.lines).toHaveLength(2);
    expect(po.total).toBe(view.estimatedTotal);
    expect(po.status).toBe("approved"); // below the company's approval threshold

    // The draft is gone, and submitting again has nothing to save.
    expect(((await callTool(a.token, "view_po_draft")).structuredContent as { items: unknown[] }).items).toHaveLength(0);
    const empty = await callTool(a.token, "submit_po_draft");
    expect(empty.isError).toBe(true);
    expect(sumLines(empty.content?.[0]?.text)).toContain("empty");

    // The order is really saved.
    const listed = await callTool(a.token, "list_purchase_orders", { limit: 5 });
    expect((listed.structuredContent as { orders: Array<{ poId: string }> }).orders.some((o) => o.poId === po.poId)).toBe(true);
  });

  it("a retry of the same draft returns the saved order and never saves a second one", async () => {
    const user = { orgId: a.orgId, userId: "retry-user" };
    const draft = await stub(tenantObjectName(user)).addItem({ itemId: "itm_002", quantity: 4 }, { supplierId: "sup_001" });
    const today = new Date().toISOString().slice(0, 10);
    const poId = draftPoId(draft, today);
    expect(draftPoId(draft, today)).toBe(poId); // deterministic

    const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
    db.on("error", () => {});
    await db.connect();
    try {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [a.orgId]);
      const input = { supplierId: "sup_001", lines: [{ item_id: "itm_002", quantity: 4 }], notes: "", threshold: 50000, poId };
      const one = await createPurchaseOrder(db, a.orgId, "u", input);
      const two = await createPurchaseOrder(db, a.orgId, "u", input);
      expect(two).toEqual(one);
      const count = await db.query("SELECT count(*)::int AS n FROM purchase_orders WHERE org_id = $1 AND po_id = $2", [a.orgId, poId]);
      expect(count.rows[0].n).toBe(1);
      await db.query("ROLLBACK");
    } finally {
      await db.end();
    }
  });

  it("refuses unknown items, a second supplier in one draft, and an empty submit", async () => {
    expect((await callTool(a.token, "add_to_po_draft", { item_id: "itm_nope", quantity: 1 })).isError).toBe(true);
    await callTool(a.token, "add_to_po_draft", { item_id: "itm_001", quantity: 1 });
    const other = await callTool(a.token, "add_to_po_draft", { item_id: "itm_005", quantity: 1 });
    expect(other.isError).toBe(true);
    expect(sumLines(other.content?.[0]?.text)).toContain("different supplier");
    expect((await callTool(a.token, "clear_po_draft")).structuredContent).toEqual({ cleared: true });
    expect((await callTool(a.token, "clear_po_draft")).structuredContent).toEqual({ cleared: false });
    expect((await callTool(a.token, "submit_po_draft")).isError).toBe(true);
  });

  it("keeps each user's draft to themselves", async () => {
    await callTool(a.token, "add_to_po_draft", { item_id: "itm_003", quantity: 7 });
    const other = await callTool(b.token, "view_po_draft");
    expect((other.structuredContent as { items: unknown[] }).items).toHaveLength(0);
    await callTool(a.token, "clear_po_draft");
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
    const s = stub(name);
    for (let i = 0; i < RATE_LIMIT.max; i++) await s.checkRate();
    const blocked = await callTool(b.token, "clear_po_draft");
    expect(blocked.isError).toBe(true);
    expect(sumLines(blocked.content?.[0]?.text)).toMatch(/RATE_LIMITED.*Wait \d+ seconds/);
    expect((await callTool(b.token, "view_po_draft")).isError).toBeUndefined();
  });
});

describe("stale drafts", () => {
  it("an alarm deletes a draft left for 24 hours, and keeps a fresh one", async () => {
    const s = stub("org:alarm:user:stale");
    const t0 = Date.now();
    await s.addItem({ itemId: "itm_001", quantity: 1 }, {}, t0);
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
