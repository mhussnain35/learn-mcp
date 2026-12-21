/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { seedInventory } from "../db/seed-inventory";
import { recordMovement } from "../src/inventory";
import { callTool, callToolRaw, connectNewUser, orgOf, registerClient } from "./helpers";

let token: string;
let orgId: string;
let counter = 0;

const text = (r: { content?: unknown }) => ((r.content as Array<{ text?: string }> | undefined)?.[0]?.text ?? "");
const stockOf = async (itemId: string) => {
  const r = await callTool(token, "list_stock", { limit: 100 });
  const rows = (r.structuredContent as { items: Array<{ itemId: string; onHand: number }> }).items;
  return rows.find((x) => x.itemId === itemId)!.onHand;
};
const confirmed = async (tool: string, args: Record<string, unknown>) => callTool(token, tool, args); // helpers.callTool confirms for us

/** A new company with seeded stock, so each group of tests has its own write budget (20 changes a minute per user). */
async function freshCompany() {
  token = (await connectNewUser(await registerClient(), `inventory-${++counter}@example.com`)).token;
  orgId = orgOf(token);
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await seedInventory(db, orgId, "a");
  } finally {
    await db.end();
  }
}

describe("stock", () => {
  beforeAll(freshCompany);

  it("is the sum of the movements, and a change shows up straight away", async () => {
    const before = await stockOf("itm_002");
    const r = await callTool(token, "record_stock_movement", { item_id: "itm_002", quantity_change: 5, reason: "receipt" });
    expect(r.isError, text(r)).toBeUndefined();
    expect(await stockOf("itm_002")).toBe(before + 5);
  });

  it("can never go below zero: a sale bigger than what is on hand is refused and changes nothing", async () => {
    const before = await stockOf("itm_003");
    const r = await callTool(token, "record_stock_movement", { item_id: "itm_003", quantity_change: -(before + 1), reason: "sale" });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/Not enough stock.*Nothing was changed/);
    expect(await stockOf("itm_003")).toBe(before);
  });

  it("holds when many scans arrive at once: only what is on hand can be sold, never more", async () => {
    const before = await stockOf("itm_004");
    const n = before + 6;
    // One database connection per scan, all at the same moment, as the database itself sees them.
    const results = await Promise.all(
      Array.from({ length: n }, async () => {
        const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
        db.on("error", () => {});
        await db.connect();
        try {
          await db.query("BEGIN");
          await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
          await recordMovement(db, orgId, "scanner", { itemId: "itm_004", change: -1, reason: "sale" });
          await db.query("COMMIT");
          return "ok";
        } catch {
          await db.query("ROLLBACK").catch(() => {});
          return "refused";
        } finally {
          await db.end();
        }
      }),
    );
    expect(results.filter((r) => r === "ok")).toHaveLength(before);
    expect(results.filter((r) => r === "refused")).toHaveLength(6);
    expect(await stockOf("itm_004")).toBe(0);
  }, 60_000);

  it("refuses a receipt that takes stock away and a sale that adds it", async () => {
    expect((await callTool(token, "record_stock_movement", { item_id: "itm_001", quantity_change: -1, reason: "receipt" })).isError).toBe(true);
    expect((await callTool(token, "record_stock_movement", { item_id: "itm_001", quantity_change: 1, reason: "sale" })).isError).toBe(true);
  });
});

describe("purchase orders", () => {
  beforeAll(freshCompany);

  it("a small order is approved straight away; receiving it adds the stock once", async () => {
    const made = await callTool(token, "create_purchase_order", { supplier_id: "sup_001", lines: [{ item_id: "itm_001", quantity: 10 }] });
    expect(made.isError, text(made)).toBeUndefined();
    const po = made.structuredContent as { poId: string; status: string; total: number };
    expect(po.status).toBe("approved");
    const before = await stockOf("itm_001");
    expect((await callTool(token, "receive_purchase_order", { po_id: po.poId })).isError).toBeUndefined();
    expect(await stockOf("itm_001")).toBe(before + 10);
    const again = await callTool(token, "receive_purchase_order", { po_id: po.poId });
    expect(again.isError).toBe(true);
    expect(await stockOf("itm_001")).toBe(before + 10); // not added twice
  });

  it("a big order waits for a manager, can't be received first, and is approved on confirmation", async () => {
    const made = await callTool(token, "create_purchase_order", { supplier_id: "sup_001", lines: [{ item_id: "itm_001", quantity: 2000 }] });
    const po = made.structuredContent as { poId: string; status: string };
    expect(po.status).toBe("pending_approval");
    const early = await callTool(token, "receive_purchase_order", { po_id: po.poId });
    expect(early.isError).toBe(true);
    const raw = await callToolRaw(token, "approve_purchase_order", { po_id: po.poId });
    expect(text(raw)).toMatch(/^CONFIRMATION_REQUIRED/); // asks first
    const ok = await confirmed("approve_purchase_order", { po_id: po.poId });
    expect(ok.isError, text(ok)).toBeUndefined();
    expect((ok.structuredContent as { status: string }).status).toBe("approved");
  });

  it("cancel works once, and a received order can't be cancelled", async () => {
    const made = await callTool(token, "create_purchase_order", { supplier_id: "sup_002", lines: [{ item_id: "itm_005", quantity: 3 }] });
    const id = (made.structuredContent as { poId: string }).poId;
    expect((await confirmed("cancel_purchase_order", { po_id: id })).isError).toBeUndefined();
    expect((await confirmed("cancel_purchase_order", { po_id: id })).isError).toBe(true);
    const other = await callTool(token, "create_purchase_order", { supplier_id: "sup_002", lines: [{ item_id: "itm_005", quantity: 3 }] });
    const id2 = (other.structuredContent as { poId: string }).poId;
    await callTool(token, "receive_purchase_order", { po_id: id2 });
    expect((await confirmed("cancel_purchase_order", { po_id: id2 })).isError).toBe(true);
  });

  it("one order, one supplier: a line from another supplier is refused", async () => {
    const r = await callTool(token, "create_purchase_order", { supplier_id: "sup_001", lines: [{ item_id: "itm_001", quantity: 1 }, { item_id: "itm_005", quantity: 1 }] });
    expect(r.isError).toBe(true);
  });

  it("lists orders by status", async () => {
    await callTool(token, "create_purchase_order", { supplier_id: "sup_001", lines: [{ item_id: "itm_001", quantity: 2000 }] });
    const r = await callTool(token, "list_purchase_orders", { status: "pending_approval" });
    const rows = (r.structuredContent as { orders: Array<{ status: string }> }).orders;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((o) => o.status === "pending_approval")).toBe(true);
  });
});

describe("kpis", () => {
  beforeAll(async () => {
    await freshCompany();
    await callTool(token, "create_purchase_order", { supplier_id: "sup_001", lines: [{ item_id: "itm_001", quantity: 2000 }] });
  });

  it("count what is low, out of stock and waiting for approval", async () => {
    const k = (await callTool(token, "get_inventory_kpis", {})).structuredContent as Record<string, number>;
    expect(k.stockValue).toBeGreaterThan(0);
    expect(k.awaitingApproval).toBeGreaterThanOrEqual(1);
    expect(k.items).toBe(10);
  });
});
