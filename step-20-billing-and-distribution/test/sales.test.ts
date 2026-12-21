/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { QUESTIONS } from "../src/sales";
import { callMcp, connectNewUser, registerClient } from "./helpers";

type Rows = Array<Record<string, string | number | null>>;

let seeded: { token: string; orgId: string };
let empty: { token: string; orgId: string };

function orgOf(token: string): string {
  const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return (JSON.parse(atob(payload)) as { org_id: string }).org_id;
}

async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const { body } = await callMcp(token, "tools/call", { name, arguments: args });
  return body.result!;
}

beforeAll(async () => {
  const clientId = await registerClient();
  const a = await connectNewUser(clientId, "seeded@example.com");
  const b = await connectNewUser(clientId, "empty@example.com");
  seeded = { token: a.token, orgId: orgOf(a.token) };
  empty = { token: b.token, orgId: orgOf(b.token) };

  // Load the demo sales data into the first user's company only, the same
  // way `npm run db:seed` does.
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await copyDemoData(db, seeded.orgId);
  } finally {
    await db.end();
  }
});

describe("tools", () => {
  it("offers the sales and company tools, with the right ones marked as writing", async () => {
    const { body } = await callMcp(seeded.token, "tools/list");
    const tools = body.result?.tools ?? [];
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_kpis",
      "get_sales_summary",
      "invite_member",
      "list_audit_logs",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "remove_member",
      "search_sales_policy",
      "show_order_form",
      "start_sales_report",
      "submit_draft",
      "subscribe_events",
      "unsubscribe_events",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
    const writes = ["add_policy_document", "add_to_draft", "approve_report", "bulk_import_orders", "clear_draft", "create_order", "generate_sales_report", "invite_member", "remove_member", "start_sales_report", "submit_draft", "subscribe_events", "unsubscribe_events", "update_company_playbook", "update_company_settings", "upgrade_plan"];
    const destructive = ["add_policy_document", "clear_draft", "remove_member", "update_company_playbook", "update_company_settings"];
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint, tool.name).toBe(!writes.includes(tool.name));
      expect(tool.annotations?.destructiveHint, tool.name).toBe(destructive.includes(tool.name));
    }
  });
});

describe("describe_schema", () => {
  it("describes the five 3NF tables with company-scoped keys", async () => {
    const result = await call(seeded.token, "describe_schema");
    const tables = (result.structuredContent as {
      tables: Array<{ name: string; primaryKey: string[]; foreignKeys: Array<{ columns: string[]; referencesTable: string }> }>;
    }).tables;
    expect(tables.map((t) => t.name)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
    const items = tables.find((t) => t.name === "order_items")!;
    expect(items.primaryKey).toEqual(["org_id", "order_id", "product_id"]);
    for (const table of tables) {
      expect(table.primaryKey[0]).toBe("org_id");
      for (const fk of table.foreignKeys) expect(fk.columns[0]).toBe("org_id");
    }
  });
});

describe("answer_business_question", () => {
  it.each(Object.keys(QUESTIONS))("answers %s from the seeded company", async (question) => {
    const result = await call(seeded.token, "answer_business_question", { question });
    expect(result.isError).toBeUndefined();
    const out = result.structuredContent as { year: number; rows: Rows };
    expect(out.year).toBe(2026);
    expect(out.rows.length).toBeGreaterThan(0);
  });

  it("gives the right totals", async () => {
    const aov = await call(seeded.token, "answer_business_question", { question: "average_order_value" });
    const [row] = (aov.structuredContent as { rows: Rows }).rows;
    expect(row.orders).toBe(167);

    const monthly = await call(seeded.token, "answer_business_question", { question: "monthly_revenue", limit: 12 });
    const months = (monthly.structuredContent as { rows: Rows }).rows;
    expect(months).toHaveLength(12);
    const sum = months.reduce((total, m) => total + Number(m.revenue), 0);
    expect(sum).toBeCloseTo(Number(row.revenue), 2);
  });

  it("finds the customer who went quiet and the products whose price changed", async () => {
    const inactive = await call(seeded.token, "answer_business_question", { question: "inactive_customers" });
    expect((inactive.structuredContent as { rows: Rows }).rows.map((r) => r.customer)).toContain("Bahawalpur Mart");

    const prices = await call(seeded.token, "answer_business_question", { question: "price_changes" });
    expect((prices.structuredContent as { rows: Rows }).rows.map((r) => r.product)).toEqual(
      expect.arrayContaining(["Black Tea 950g", "Cooking Oil 5L"]),
    );
  });

  it("refuses a question that isn't on the list", async () => {
    const { body } = await callMcp(seeded.token, "tools/call", {
      name: "answer_business_question",
      arguments: { question: "DROP TABLE orders" },
    });
    expect(body.error ?? body.result?.isError).toBeTruthy();
  });
});

describe("tenant isolation", () => {
  it("another company sees none of the seeded company's sales", async () => {
    const result = await call(empty.token, "answer_business_question", { question: "top_customers" });
    expect((result.structuredContent as { rows: Rows }).rows).toEqual([]);
    expect(result.content?.[0]?.text).toContain("no sales data");

    const compared = await call(empty.token, "compare_designs", { comparison: "customer_cities" });
    expect((compared.structuredContent as { normalized: Rows }).normalized).toEqual([]);
  });
});

describe("compare_designs", () => {
  it("shows Karachi Foods with two cities in the spreadsheet and one in the 3NF design", async () => {
    const result = await call(seeded.token, "compare_designs", { comparison: "customer_cities" });
    const out = result.structuredContent as { flat: Rows; normalized: Rows; findings: string[] };
    const flat = out.flat.find((r) => r.email === "orders@karachifoods.pk")!;
    expect(flat.distinct_values).toBe(2);
    const normalized = out.normalized.filter((r) => r.email === "orders@karachifoods.pk");
    expect(normalized).toEqual([{ email: "orders@karachifoods.pk", city: "Hyderabad" }]);
    expect(out.findings[0]).toContain("Update anomaly");
  });

  it("shows the spreadsheet's category totals coming out short", async () => {
    const result = await call(seeded.token, "compare_designs", { comparison: "revenue_by_category" });
    const out = result.structuredContent as { flat: Rows; normalized: Rows };
    const flatTotal = out.flat.reduce((t, r) => t + Number(r.revenue ?? 0), 0);
    const normalizedTotal = out.normalized.reduce((t, r) => t + Number(r.revenue), 0);
    expect(flatTotal).toBeLessThan(normalizedTotal);
  });

  it.each(["customer_names", "product_prices"])("runs %s", async (comparison) => {
    const result = await call(seeded.token, "compare_designs", { comparison });
    expect(result.isError).toBeUndefined();
    expect((result.structuredContent as { findings: string[] }).findings.length).toBeGreaterThan(0);
  });
});
