/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { callMcp, callTool, connectNewUser, orgOf, registerClient } from "./helpers";

let a: { token: string; orgId: string };
let b: { token: string; orgId: string };

const WIDGET_OF = {
  list_orders: "ui://stockroom/orders-table.html",
  get_sales_summary: "ui://stockroom/sales-chart.html",
  show_order_form: "ui://stockroom/order-form.html",
  get_sales_kpis: "ui://stockroom/kpi-card.html",
} as const;

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "widgets-a@example.com");
  const two = await connectNewUser(clientId, "widgets-b@example.com");
  a = { token: one.token, orgId: orgOf(one.token) };
  b = { token: two.token, orgId: orgOf(two.token) };
  // Only company A gets the demo data, so B's form must come back empty.
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await copyDemoData(db, a.orgId);
  } finally {
    await db.end();
  }
});

describe("widget screens", () => {
  it("each screen tool points at its own ui:// resource, in both spellings", async () => {
    const { body } = await callMcp(a.token, "tools/list");
    const tools = (body.result?.tools ?? []) as Array<{ name: string; _meta?: { ui?: { resourceUri?: string }; [key: string]: unknown } }>;
    for (const [name, uri] of Object.entries(WIDGET_OF)) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?._meta?.ui?.resourceUri, name).toBe(uri);
      expect(tool?._meta?.["ui/resourceUri"], name).toBe(uri);
    }
    // The other tools stay plain text and JSON.
    expect(tools.find((t) => t.name === "describe_schema")?._meta?.ui).toBeUndefined();
  });

  it("each resource is a self-contained page with the MCP Apps MIME type and no outside domains", async () => {
    for (const uri of Object.values(WIDGET_OF)) {
      const { body } = await callMcp(a.token, "resources/read", { uri });
      const content = body.result?.contents?.[0] as { mimeType?: string; text?: string; _meta?: { ui?: { csp?: unknown } } } | undefined;
      expect(content?.mimeType, uri).toBe("text/html;profile=mcp-app");
      expect(content?.text, uri).toContain('<div id="root">');
      expect(content?.text, uri).not.toMatch(/src="https?:/);
      expect(content?._meta?.ui?.csp, uri).toBeUndefined();
    }
  });

  it("the pages hold no company data, so reading one as B shows nothing of A's", async () => {
    const { body } = await callMcp(b.token, "resources/read", { uri: WIDGET_OF.list_orders });
    expect(JSON.stringify(body)).not.toContain(a.orgId);
  });

  it("the tools keep sending a text answer too, for hosts that show no screens", async () => {
    for (const [name, args] of [["list_orders", { limit: 3 }], ["get_sales_summary", { group_by: "product", limit: 3 }], ["show_order_form", {}], ["get_sales_kpis", { period: "all_time" }]] as const) {
      const result = await callTool(a.token, name, args);
      expect(result.isError, name).toBeFalsy();
      expect(result.content?.[0]?.text?.length, name).toBeGreaterThan(20);
      expect(result.structuredContent, name).toBeTruthy();
    }
  });
});

describe("order form", () => {
  it("offers the caller's own customers and products only", async () => {
    const forA = await callTool(a.token, "show_order_form");
    const options = forA.structuredContent as { customers: Array<{ id: string }>; products: Array<{ id: string; price: number }> };
    expect(options.customers.length).toBe(12);
    expect(options.products.length).toBe(16);
    expect(options.products.every((p) => typeof p.price === "number")).toBe(true);

    const forB = await callTool(b.token, "show_order_form");
    expect(forB.structuredContent).toEqual({ customers: [], products: [] });
  });

  it("the form's create_order call is checked for the caller's company, not trusted from the form", async () => {
    const options = (await callTool(a.token, "show_order_form")).structuredContent as { customers: Array<{ id: string }>; products: Array<{ id: string }> };
    // B guesses A's customer and product IDs, as a tampered form could.
    const refused = await callTool(b.token, "create_order", {
      customer_id: options.customers[0].id,
      items: [{ product_id: options.products[0].id, quantity: 1 }],
    });
    expect(refused.isError).toBe(true);
    // A's own order goes through.
    const ok = await callTool(a.token, "create_order", {
      customer_id: options.customers[0].id,
      items: [{ product_id: options.products[0].id, quantity: 2 }],
    });
    expect(ok.isError, ok.content?.[0]?.text).toBeFalsy();
  });
});
