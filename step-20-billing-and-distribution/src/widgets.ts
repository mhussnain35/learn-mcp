import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { ORDERS_TABLE_HTML, ORDER_FORM_HTML, SALES_CHART_HTML, TASK_STATUS_HTML, KPI_CARD_HTML, PLAN_CARD_HTML } from "./widgets.generated";

/**
 * The dashboard widget library: six screens with the same props shape (the
 * tool's structuredContent), the same theme variables (widgets/styles.css, host
 * colours first) and one description each that tells the model when to pick it.
 * Each is a self-contained React page the host shows in a sandboxed frame; a
 * tool points at it with _meta.ui.resourceUri and the host pipes that tool's
 * result into it. They declare no outside domains, so the frame can reach
 * nothing but the host (CSP blocks everything else).
 */
export const WIDGETS = {
  kpiCard: {
    uri: "ui://stockroom/kpi-card.html",
    name: "KPI card",
    html: KPI_CARD_HTML,
    description: "A summary card for one period: revenue with its change, orders, average order, top customer and product, a monthly trend, a next-quarter run-rate, pending imports and the user's draft. Use it for overview questions (how are we doing, what is the forecast, what is pending).",
  },
  salesChart: {
    uri: "ui://stockroom/sales-chart.html",
    name: "Sales chart",
    html: SALES_CHART_HTML,
    description: "Horizontal bars of revenue grouped by month, product or customer. Use it when the user wants a chart, a ranking or a breakdown.",
  },
  ordersTable: {
    uri: "ui://stockroom/orders-table.html",
    name: "Orders table",
    html: ORDERS_TABLE_HTML,
    description: "A table of individual orders with customer, date, status and total. Use it to look up or list orders.",
  },
  orderForm: {
    uri: "ui://stockroom/order-form.html",
    name: "Order form",
    html: ORDER_FORM_HTML,
    description: "A form to build and save a new order. Use it when the user wants to create or place an order.",
  },
  taskStatus: {
    uri: "ui://stockroom/task-status.html",
    name: "Task status",
    html: TASK_STATUS_HTML,
    description: "Progress and the final report of a long-running sales report task. Use it when the user starts or checks a report.",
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
