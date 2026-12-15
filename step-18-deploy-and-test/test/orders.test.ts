/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

interface OrderRow { orderId: string; orderDate: string; customerId: string; customer: string; total: number }
interface Page { orders: OrderRow[]; nextCursor: string | null; matching: { orders: number; revenue: number } }

let token: string;

beforeAll(async () => {
  const clientId = await registerClient();
  ({ token } = await connectNewUser(clientId, "orders@example.com"));
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await copyDemoData(db, orgOf(token));
  } finally {
    await db.end();
  }
});

async function page(args: Record<string, unknown>): Promise<Page> {
  const result = await callTool(token, "list_orders", args);
  expect(result.isError, result.content?.[0]?.text).toBeUndefined();
  return result.structuredContent as unknown as Page;
}

describe("list_orders", () => {
  it("pages through every order once, newest first", async () => {
    const seen: OrderRow[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const p = await page({ limit: 50, ...(cursor ? { cursor } : {}) });
      seen.push(...p.orders);
      cursor = p.nextCursor ?? undefined;
      pages++;
    } while (cursor);

    expect(pages).toBe(4); // 167 orders, 50 a page
    expect(seen).toHaveLength(167);
    expect(new Set(seen.map((o) => o.orderId)).size).toBe(167);
    const keys = seen.map((o) => `${o.orderDate} ${o.orderId}`);
    expect(keys).toEqual([...keys].sort().reverse());
  });

  it("reports the total that matches, not just the page", async () => {
    const p = await page({ limit: 5 });
    expect(p.orders).toHaveLength(5);
    expect(p.matching.orders).toBe(167);
    expect(p.nextCursor).not.toBeNull();
  });

  it("filters by date range, customer name and product name", async () => {
    const october = await page({ from: "2026-10-01", to: "2026-10-31", limit: 50 });
    expect(october.orders.length).toBeGreaterThan(0);
    for (const o of october.orders) expect(o.orderDate.slice(0, 7)).toBe("2026-10");

    const karachi = await page({ customer: "karachi", limit: 50 });
    expect(karachi.orders.length).toBeGreaterThan(0);
    for (const o of karachi.orders) expect(o.customer).toBe("Karachi Foods");

    // An ID works as well as a name.
    const byId = await page({ customer: karachi.orders[0].customerId, limit: 50 });
    expect(byId.matching.orders).toBe(karachi.matching.orders);

    const tea = await page({ product: "green tea", limit: 50 });
    expect(tea.matching.orders).toBeGreaterThan(0);
    expect(tea.matching.orders).toBeLessThan(167);
  });

  it("gives clear, recoverable errors", async () => {
    const badCursor = await callTool(token, "list_orders", { cursor: "not-a-cursor" });
    expect(badCursor.isError).toBe(true);
    expect(badCursor.content?.[0]?.text).toContain("cursor isn't valid");

    const backwards = await callTool(token, "list_orders", { from: "2026-12-01", to: "2026-01-01" });
    expect(backwards.isError).toBe(true);
    expect(backwards.content?.[0]?.text).toContain("after");
  });
});

describe("get_sales_summary", () => {
  it("totals by month in date order, matching the order list", async () => {
    const result = await callTool(token, "get_sales_summary", { group_by: "month", from: "2026-01-01", to: "2026-12-31" });
    const out = result.structuredContent as { rows: Array<{ key: string; revenue: number }>; total: { revenue: number } };
    expect(out.rows).toHaveLength(12);
    expect(out.rows.map((r) => r.key)).toEqual([...out.rows.map((r) => r.key)].sort());
    const all = await page({ limit: 1 });
    expect(out.total.revenue).toBeCloseTo(all.matching.revenue, 2);
  });

  it.each(["product", "customer"])("ranks by %s, highest revenue first, with IDs", async (group_by) => {
    const result = await callTool(token, "get_sales_summary", { group_by, limit: 5 });
    const rows = (result.structuredContent as { rows: Array<{ key: string; revenue: number }> }).rows;
    expect(rows).toHaveLength(5);
    expect(rows[0].key).toMatch(/^(prd|cus)_\d{3}$/);
    for (let i = 1; i < rows.length; i++) expect(rows[i].revenue).toBeLessThanOrEqual(rows[i - 1].revenue);
  });
});

describe("create_order", () => {
  it("saves the order and its lines at the current list price", async () => {
    const result = await callTool(token, "create_order", {
      customer_id: "cus_001",
      order_date: "2026-12-11",
      items: [{ product_id: "prd_001", quantity: 2 }, { product_id: "prd_002", quantity: 3 }],
    });
    expect(result.isError, result.content?.[0]?.text).toBeUndefined();
    const order = result.structuredContent as { orderId: string; total: number; items: Array<{ unitPrice: number; lineTotal: number }> };
    expect(order.orderId).toMatch(/^SO-2026-[A-Z2-9]{6}$/);
    expect(order.items).toHaveLength(2);
    expect(order.total).toBeCloseTo(order.items.reduce((t, i) => t + i.lineTotal, 0), 2);

    // It shows up in list_orders with the same total.
    const listed = await page({ from: "2026-12-11", to: "2026-12-11", customer: "cus_001", limit: 50 });
    const found = listed.orders.find((o) => o.orderId === order.orderId);
    expect(found?.total).toBeCloseTo(order.total, 2);
  });

  it("refuses bad input without saving anything", async () => {
    const before = (await page({ limit: 1 })).matching.orders;

    const cases: Array<[Record<string, unknown>, string]> = [
      [{ customer_id: "cus_999", items: [{ product_id: "prd_001", quantity: 1 }] }, "Customer not found: cus_999"],
      // The order header would be valid; the missing product must stop it too.
      [{ customer_id: "cus_001", items: [{ product_id: "prd_001", quantity: 1 }, { product_id: "prd_999", quantity: 1 }] }, "Product not found: prd_999"],
      [{ customer_id: "cus_001", items: [{ product_id: "prd_001", quantity: 1 }, { product_id: "prd_001", quantity: 2 }] }, "appears more than once"],
      [{ customer_id: "cus_001", order_date: "2099-01-01", items: [{ product_id: "prd_001", quantity: 1 }] }, "in the future"],
    ];
    for (const [args, message] of cases) {
      const result = await callTool(token, "create_order", args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
      expect(result.content?.[0]?.text).toContain(message);
    }

    // Schema checks: zero quantity, no lines.
    for (const args of [
      { customer_id: "cus_001", items: [{ product_id: "prd_001", quantity: 0 }] },
      { customer_id: "cus_001", items: [] },
    ]) {
      const result = await callTool(token, "create_order", args);
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }

    expect((await page({ limit: 1 })).matching.orders).toBe(before);
  });
});
