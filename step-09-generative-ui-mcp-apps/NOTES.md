Live URL: https://learn-mcp-step-09.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 09 Notes — Generative UI with MCP Apps

## What I Built

- **React widget build (`scripts/build-widgets.mjs`, `widgets/*.tsx`):** Each widget is a small React page that uses the standard `@modelcontextprotocol/ext-apps/react` hooks. `esbuild` bundles it with its CSS and the MCP Apps client into one self-contained HTML page and writes all three as strings into `src/widgets.generated.ts`, because a Worker has no file system. `npm run deploy` builds the widgets first.
- **Three `ui://` resources (`src/widgets.ts`, mime type `text/html;profile=mcp-app`):**
  - `ui://stockroom/orders-table.html` (`OrdersTable`, linked to `list_orders`): orders with a "large" badge and a "Show more" button that calls `list_orders` again with the next cursor and the same filters.
  - `ui://stockroom/sales-chart.html` (`SalesChart`, linked to `get_sales_summary`): revenue bars by month, product or customer, with the total in the heading.
  - `ui://stockroom/order-form.html` (`OrderForm`, linked to the new `show_order_form`): customer and product pickers from the company's own data; Create order calls `create_order` through the host and shows the new order.
- **Text fallback & portability:** Every tool still returns text and `structuredContent`, so apps that show no screens work. Each tool points at its widget with `_meta.ui.resourceUri` and the older `ui/resourceUri` key, and the code uses only the standard APIs, nothing ChatGPT-only. The widgets declare no outside domains, so the sandbox can reach nothing but the host. Tool descriptions say which screen they open, so the model picks the table, chart or form.

## Verification

- `npm run build:widgets` + `npm run typecheck` (`cf workers types && tsc`): passed with 0 errors.
- `npm test` (`vitest run`): **143 / 143** tests passed, including 6 new in `test/widgets.test.ts` (tool-to-widget links, MIME type, no outside domains, text answers kept, form options per company, a tampered `create_order` refused).
- Deployed to Cloudflare Workers: `https://learn-mcp-step-09.httpshussnainkhanworkersdev.workers.dev/mcp`.
- Tested in **Claude** (`claude.png`): FILL IN, which widget showed and for which company.
- Tested in **ChatGPT** (`chatgpt.png`): FILL IN, which widget showed and for which company.
- Tenant isolation: the pages hold no company data, so reading one as another company shows nothing of the first's. The form lists only the caller's own customers and products (an empty company gets empty lists), and every tool a widget calls, `list_orders` and `create_order`, checks the caller's company again on the server.

Practice: FILL IN

## In My Words

Stockroom now shows real screens in the chat. Staff can see orders in a table, revenue as a chart, and fill in an order form instead of typing IDs, while the same tools still answer in plain text where screens aren't supported.

## Reflection

- **What I learned:** How an MCP tool opens a screen in the chat: the server registers a `ui://` page, the tool points to it, and the page can call tools back through the host.
- **What was hard and how I got past it:** Fitting React into a Worker with no file system. I bundled each widget into one HTML string at build time and tested what the tools list and the resources return.
- **What I will learn next on my own:** Making the widgets lighter, since each page is about 875 KB, and checking them on a phone.
