import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { STOCK_TABLE_HTML, REORDER_FORM_HTML, PO_CARD_HTML, KPI_CARD_HTML, PLAN_CARD_HTML } from "./widgets.generated";

/**
 * The widget library: five screens with the same props shape (the
 * tool's structuredContent), the same theme variables (widgets/styles.css, host
 * colours first) and one description each that tells the model when to pick it.
 * Each is a self-contained React page the host shows in a sandboxed frame; a
 * tool points at it with _meta.ui.resourceUri and the host pipes that tool's
 * result into it. They declare no outside domains, so the frame can reach
 * nothing but the host (CSP blocks everything else).
 */
export const WIDGETS = {
  stockTable: {
    uri: "ui://stockroom/stock-table.html",
    name: "Stock table",
    html: STOCK_TABLE_HTML,
    description: "A table of items with SKU, supplier, how many are on hand, the reorder level and a status (ok, low, out). Use it to look up or list stock, or to show what needs reordering.",
  },
  reorderForm: {
    uri: "ui://stockroom/reorder-form.html",
    name: "Reorder form",
    html: REORDER_FORM_HTML,
    description: "A form to pick a supplier, set quantities (pre-filled for low items) and create a purchase order. Use it when the user wants to reorder or restock and has not given every detail.",
  },
  poCard: {
    uri: "ui://stockroom/po-card.html",
    name: "Purchase order card",
    html: PO_CARD_HTML,
    description: "One purchase order: supplier, status, each line with cost, the total and what happens next. Use it when the user creates, checks, approves, receives or cancels a specific purchase order.",
  },
  kpiCard: {
    uri: "ui://stockroom/kpi-card.html",
    name: "KPI dashboard",
    html: KPI_CARD_HTML,
    description: "A dashboard for the whole stockroom: stock value, items low or out, open purchase orders and the ones waiting for a manager, units in and out in 30 days, and the lowest items. Use it for overview questions (how are we doing, what needs attention).",
  },
  planCard: {
    uri: "ui://stockroom/plan-card.html",
    name: "Plan card",
    html: PLAN_CARD_HTML,
    description: "The company's plan, this month's usage against its limits, and, after an upgrade request, a button that opens Stripe's checkout page outside the chat. Use it when the user asks about their plan, usage or limits, or wants to upgrade.",
  },
} as const;

/** The tool-side pointer. The flat key is the older spelling some hosts (ChatGPT) still read. */
export const uiMeta = (uri: string) => ({ ui: { resourceUri: uri }, "ui/resourceUri": uri });

export function registerWidgets(server: McpServer): void {
  for (const w of Object.values(WIDGETS)) {
    registerAppResource(
      server,
      w.name,
      w.uri,
      { description: w.description, _meta: { ui: { prefersBorder: true } } },
      async () => ({ contents: [{ uri: w.uri, mimeType: RESOURCE_MIME_TYPE, text: w.html }] }),
    );
  }
}
