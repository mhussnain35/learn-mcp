import type { McpServer } from "@modelcontextprotocol/server";
import { RESOURCE_MIME_TYPE, registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import { ORDERS_TABLE_HTML, ORDER_FORM_HTML, SALES_CHART_HTML, TASK_STATUS_HTML } from "./widgets.generated";

/**
 * Four fixed screens. Each is a self-contained React page the host shows in a
 * sandboxed frame; a tool points at it with _meta.ui.resourceUri and the host
 * pipes that tool's result into it. They declare no outside domains, so the
 * frame can reach nothing but the host (CSP blocks everything else).
 */
export const WIDGETS = {
  ordersTable: { uri: "ui://stockroom/orders-table.html", name: "Orders table", html: ORDERS_TABLE_HTML },
  salesChart: { uri: "ui://stockroom/sales-chart.html", name: "Sales chart", html: SALES_CHART_HTML },
  orderForm: { uri: "ui://stockroom/order-form.html", name: "Order form", html: ORDER_FORM_HTML },
  taskStatus: { uri: "ui://stockroom/task-status.html", name: "Task status", html: TASK_STATUS_HTML },
} as const;

/** The tool-side pointer. The flat key is the older spelling some hosts (ChatGPT) still read. */
export const uiMeta = (uri: string) => ({ ui: { resourceUri: uri }, "ui/resourceUri": uri });

export function registerWidgets(server: McpServer): void {
  for (const w of Object.values(WIDGETS)) {
    registerAppResource(
      server,
      w.name,
      w.uri,
      { description: `${w.name} screen for Stockroom`, _meta: { ui: { prefersBorder: true } } },
      async () => ({ contents: [{ uri: w.uri, mimeType: RESOURCE_MIME_TYPE, text: w.html }] }),
    );
  }
}
