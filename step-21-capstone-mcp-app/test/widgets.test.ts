/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import { seedInventory } from "../db/seed-inventory";
import { callMcp, callTool, connectNewUser, orgOf, registerClient } from "./helpers";

let a: { token: string; orgId: string };
let b: { token: string; orgId: string };

// The screen each tool opens: the model picks a tool from the user's intent, the tool picks the screen.
const WIDGET_OF = {
  list_stock: "ui://stockroom/stock-table.html",
  show_reorder_form: "ui://stockroom/reorder-form.html",
  create_purchase_order: "ui://stockroom/po-card.html",
  get_purchase_order: "ui://stockroom/po-card.html",
  get_inventory_kpis: "ui://stockroom/kpi-card.html",
  get_my_plan: "ui://stockroom/plan-card.html",
} as const;

beforeAll(async () => {
  const clientId = await registerClient();
  const one = await connectNewUser(clientId, "widgets-a@example.com");
  const two = await connectNewUser(clientId, "widgets-b@example.com");
  a = { token: one.token, orgId: orgOf(one.token) };
  b = { token: two.token, orgId: orgOf(two.token) };
  // Only company A is seeded, so B's screens must come back empty.
  const db = new Client({ connectionString: env.OWNER_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await seedInventory(db, a.orgId, "a");
  } finally {
    await db.end();
  }
});

describe("screens", () => {
  it("each screen tool points at its own ui:// resource, in both spellings", async () => {
    const { body } = await callMcp(a.token, "tools/list");
    const tools = (body.result?.tools ?? []) as Array<{ name: string; _meta?: { ui?: { resourceUri?: string }; [key: string]: unknown } }>;
    for (const [name, uri] of Object.entries(WIDGET_OF)) {
      const tool = tools.find((t) => t.name === name);
      expect(tool?._meta?.ui?.resourceUri, name).toBe(uri);
      expect(tool?._meta?.["ui/resourceUri"], name).toBe(uri);
    }
    // Plain tools stay text and JSON.
    expect(tools.find((t) => t.name === "list_suppliers")?._meta?.ui).toBeUndefined();
  });

  it("each resource is a self-contained page with the MCP Apps MIME type and no outside domains", async () => {
    for (const uri of new Set(Object.values(WIDGET_OF))) {
      const { body } = await callMcp(a.token, "resources/read", { uri });
      const content = body.result?.contents?.[0] as { mimeType?: string; text?: string; _meta?: { ui?: { csp?: unknown } } } | undefined;
      expect(content?.mimeType, uri).toBe("text/html;profile=mcp-app");
      expect(content?.text, uri).toContain('<div id="root">');
      expect(content?.text, uri).not.toMatch(/src="https?:/);
      expect(content?._meta?.ui?.csp, uri).toBeUndefined();
    }
  });

  it("the pages hold no company data, so reading one as B shows nothing of A's", async () => {
    const { body } = await callMcp(b.token, "resources/read", { uri: WIDGET_OF.list_stock });
    expect(JSON.stringify(body)).not.toContain(a.orgId);
  });

  it("the tools keep sending a text answer too, for hosts that show no screens", async () => {
    for (const [name, args] of [["list_stock", { limit: 3 }], ["get_inventory_kpis", {}], ["show_reorder_form", {}], ["get_my_plan", {}]] as const) {
      const result = await callTool(a.token, name, args);
      expect(result.isError, name).toBeFalsy();
      expect(result.content?.[0]?.text?.length, name).toBeGreaterThan(20);
      expect(result.structuredContent, name).toBeTruthy();
    }
  });
});

describe("reorder form", () => {
  it("offers the caller's own items and suppliers only", async () => {
    const forA = (await callTool(a.token, "show_reorder_form")).structuredContent as { items: Array<{ itemId: string; status: string; reorderQty: number }>; suppliers: unknown[]; threshold: number };
    expect(forA.items).toHaveLength(10);
    expect(forA.suppliers).toHaveLength(3);
    expect(forA.items.filter((i) => i.status !== "ok").length).toBeGreaterThan(0);
    expect(forA.threshold).toBe(50000);

    const forB = (await callTool(b.token, "show_reorder_form")).structuredContent as { items: unknown[]; suppliers: unknown[] };
    expect(forB.items).toEqual([]);
    expect(forB.suppliers).toEqual([]);
  });

  it("the form's create_purchase_order call is checked for the caller's company, not trusted from the form", async () => {
    // B guesses A's supplier and item IDs, as a tampered form could.
    const refused = await callTool(b.token, "create_purchase_order", { supplier_id: "sup_001", lines: [{ item_id: "itm_001", quantity: 1 }] });
    expect(refused.isError).toBe(true);
    const ok = await callTool(a.token, "create_purchase_order", { supplier_id: "sup_001", lines: [{ item_id: "itm_001", quantity: 2 }] });
    expect(ok.isError, ok.content?.[0]?.text).toBeFalsy();
  });
});
