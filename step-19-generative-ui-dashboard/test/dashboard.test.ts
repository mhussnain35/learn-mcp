/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { PERIODS, forecastWindow, resolvePeriod, runRate } from "../src/sales-kpis";
import { callMcp, callTool, connectNewUser, orgOf, registerClient } from "./helpers";

interface Kpis {
  period: { key: string; label: string; from: string | null; to: string | null; partial: boolean };
  revenue: number;
  orders: number;
  units: number;
  averageOrderValue: number;
  previous: { label: string; revenue: number; orders: number } | null;
  revenueChangePercent: number | null;
  topCustomer: { name: string; revenue: number } | null;
  topProduct: { name: string; revenue: number } | null;
  trend: Array<{ label: string; revenue: number }>;
  forecast: { basis: string; nextQuarterRevenue: number } | null;
  pendingImports: number;
  draft: { lines: number; units: number } | null;
}

let a: { token: string; orgId: string };
let b: { token: string; orgId: string };

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "dash-a@example.com");
  const two = await connectNewUser(clientId, "dash-b@example.com");
  a = { token: one.token, orgId: orgOf(one.token) };
  b = { token: two.token, orgId: orgOf(two.token) };
  // Only company A gets the demo data. B stays empty, so any number in B's card would be A's leaking.
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await copyDemoData(db, a.orgId);
  } finally {
    await db.end();
  }
});

const kpis = async (token: string, period?: string) => {
  const result = await callTool(token, "get_sales_kpis", period ? { period } : {});
  expect(result.isError, result.content?.[0]?.text).toBeFalsy();
  return result.structuredContent as unknown as Kpis;
};

describe("resolvePeriod", () => {
  it("counts from the latest order date, not from today", () => {
    expect(resolvePeriod("this_month", "2026-12-11")).toMatchObject({ label: "Dec 2026", from: "2026-12-01", to: "2026-12-31", partial: true });
    expect(resolvePeriod("last_month", "2026-12-11")).toMatchObject({ label: "Nov 2026", from: "2026-11-01", to: "2026-11-30", partial: false });
    expect(resolvePeriod("this_quarter", "2026-12-11")).toMatchObject({ label: "Q4 2026", from: "2026-10-01", to: "2026-12-31", partial: true });
    expect(resolvePeriod("last_quarter", "2026-12-11")).toMatchObject({ label: "Q3 2026", from: "2026-07-01", to: "2026-09-30" });
    expect(resolvePeriod("this_year", "2026-12-11")).toMatchObject({ label: "2026", from: "2026-01-01", to: "2026-12-31" });
  });

  it("rolls over the year boundary", () => {
    expect(resolvePeriod("last_month", "2026-01-15")).toMatchObject({ label: "Dec 2025", from: "2025-12-01", to: "2025-12-31" });
    expect(resolvePeriod("last_month", "2026-01-15").previous).toMatchObject({ label: "Nov 2025" });
    expect(resolvePeriod("last_quarter", "2026-02-10")).toMatchObject({ label: "Q4 2025", from: "2025-10-01", to: "2025-12-31" });
    expect(resolvePeriod("this_quarter", "2026-02-10").previous).toMatchObject({ label: "Q4 2025" });
  });

  it("marks a period that ended as not partial, and gives all_time no comparison", () => {
    expect(resolvePeriod("this_month", "2026-03-31").partial).toBe(false);
    const all = resolvePeriod("all_time", "2026-03-31");
    expect(all).toMatchObject({ from: null, to: null, previous: null, partial: false });
  });

  it("handles leap-year February and every period name", () => {
    expect(resolvePeriod("this_month", "2028-02-10")).toMatchObject({ from: "2028-02-01", to: "2028-02-29" });
    for (const p of PERIODS) expect(resolvePeriod(p, "2026-06-30").key).toBe(p);
  });
});

describe("run-rate", () => {
  it("uses the three full months before the latest order, or the latest month when it is over", () => {
    expect(forecastWindow("2026-12-11")).toEqual({ from: "2026-09-01", to: "2026-11-30" });
    expect(forecastWindow("2026-12-31")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(forecastWindow("2026-02-03")).toEqual({ from: "2025-11-01", to: "2026-01-31" });
  });

  it("is the monthly average times three, and nothing when there is no history", () => {
    const r = runRate([
      { key: "2026-09", label: "Sep 2026", revenue: 100 },
      { key: "2026-10", label: "Oct 2026", revenue: 200 },
      { key: "2026-11", label: "Nov 2026", revenue: 300 },
    ]);
    expect(r?.nextQuarterRevenue).toBe(600);
    expect(r?.basis).toContain("Sep 2026 to Nov 2026");
    expect(runRate([])).toBeNull();
  });
});

describe("get_sales_kpis", () => {
  it("points at the KPI card, in both spellings, and is read-only", async () => {
    const { body } = await callMcp(a.token, "tools/list");
    const tool = (body.result?.tools as Array<{ name: string; annotations?: { readOnlyHint?: boolean }; _meta?: { ui?: { resourceUri?: string }; [k: string]: unknown } }>).find((t) => t.name === "get_sales_kpis");
    expect(tool?._meta?.ui?.resourceUri).toBe("ui://stockroom/kpi-card.html");
    expect(tool?._meta?.["ui/resourceUri"]).toBe("ui://stockroom/kpi-card.html");
    expect(tool?.annotations?.readOnlyHint).toBe(true);
  });

  it("every widget resource carries a description that says when to use it", async () => {
    const { body } = await callMcp(a.token, "resources/list");
    const resources = (body.result?.resources ?? []) as Array<{ uri: string; description?: string }>;
    const stockroom = resources.filter((r) => r.uri.startsWith("ui://stockroom/"));
    expect(stockroom.length).toBe(5);
    for (const r of stockroom) expect(r.description?.length, r.uri).toBeGreaterThan(40);
  });

  it("gives the same totals as get_sales_summary for the same range", async () => {
    const all = await kpis(a.token, "all_time");
    const summary = (await callTool(a.token, "get_sales_summary", { group_by: "month", limit: 36 })).structuredContent as unknown as { total: { revenue: number; units: number }; rows: Array<{ orders: number }> };
    expect(all.revenue).toBeCloseTo(summary.total.revenue, 2);
    expect(all.units).toBe(summary.total.units);
    expect(all.orders).toBeGreaterThan(0);
    expect(all.averageOrderValue).toBeCloseTo(all.revenue / all.orders, 1);
    expect(all.previous).toBeNull();
    expect(all.revenueChangePercent).toBeNull();
    expect(all.topCustomer?.name).toBeTruthy();
    expect(all.topProduct?.name).toBeTruthy();
    expect(all.trend.length).toBeGreaterThan(0);
  });

  it("a period is narrower than all_time and compares with the period before", async () => {
    const all = await kpis(a.token, "all_time");
    const q = await kpis(a.token, "last_quarter");
    expect(q.revenue).toBeLessThanOrEqual(all.revenue);
    expect(q.previous).not.toBeNull();
    if (q.previous && q.previous.revenue > 0) {
      expect(q.revenueChangePercent).toBeCloseTo(((q.revenue - q.previous.revenue) / q.previous.revenue) * 100, 0);
    }
    const year = await kpis(a.token, "this_year");
    expect(year.revenue).toBeLessThanOrEqual(all.revenue);
  });

  it("defaults to this quarter and offers a run-rate with its basis", async () => {
    const k = await kpis(a.token);
    expect(k.period.key).toBe("this_quarter");
    expect(k.forecast?.nextQuarterRevenue).toBeGreaterThan(0);
    expect(k.forecast?.basis).toContain("times 3");
  });

  it("refuses a period it does not know instead of guessing dates", async () => {
    const result = await callTool(a.token, "get_sales_kpis", { period: "2026-01-01..2026-02-01" });
    expect(result.isError).toBe(true);
  });

  it("also sends a text answer for hosts that show no screens", async () => {
    const result = await callTool(a.token, "get_sales_kpis", { period: "this_year" });
    expect(result.content?.[0]?.text).toContain("Sales KPIs for");
    expect(result.content?.[0]?.text).toContain("not a prediction");
  });

  it("shows the caller's own draft only", async () => {
    expect((await kpis(a.token, "all_time")).draft).toBeNull();
    const options = (await callTool(a.token, "show_order_form")).structuredContent as { products: Array<{ id: string }> };
    const added = await callTool(a.token, "add_to_draft", { product_id: options.products[0].id, quantity: 3 });
    expect(added.isError, added.content?.[0]?.text).toBeFalsy();
    expect((await kpis(a.token, "all_time")).draft).toEqual({ lines: 1, units: 3 });
    expect((await kpis(b.token, "all_time")).draft).toBeNull();
    await callTool(a.token, "clear_draft", {});
  });
});

describe("tenant isolation of the dashboard", () => {
  it("company B, with no orders, gets an empty card with none of A's numbers or names", async () => {
    const mine = await kpis(a.token, "all_time");
    const theirs = await callTool(b.token, "get_sales_kpis", { period: "all_time" });
    expect(theirs.isError, theirs.content?.[0]?.text).toBeFalsy();
    const k = theirs.structuredContent as unknown as Kpis;
    expect(k).toMatchObject({ revenue: 0, orders: 0, units: 0, averageOrderValue: 0, topCustomer: null, topProduct: null, trend: [], forecast: null, pendingImports: 0 });
    const dump = JSON.stringify(theirs);
    expect(dump).not.toContain(a.orgId);
    expect(dump).not.toContain(mine.topCustomer!.name);
    expect(dump).not.toContain(mine.topProduct!.name);
  });

  it("every period is empty for B and the tool never takes a company ID from its input", async () => {
    for (const period of PERIODS) {
      const k = await kpis(b.token, period);
      expect(k.revenue, period).toBe(0);
      expect(k.orders, period).toBe(0);
    }
    const { body } = await callMcp(b.token, "tools/list");
    const tool = (body.result?.tools as Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }>).find((t) => t.name === "get_sales_kpis")!;
    expect(Object.keys(tool.inputSchema.properties)).toEqual(["period"]);
  });
});
