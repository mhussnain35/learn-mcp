# Dashboard eval (offline)

20/20 prompts map to a real tool, real arguments and the widget that tool opens. 10 intents, 6 widgets covered.

| id | intent | prompt | expected tool | expected widget | check |
| --- | --- | --- | --- | --- | --- |
| D01 | overview | How are we doing this quarter? | get_sales_kpis | kpi-card | ok |
| D02 | overview | Give me a snapshot of last month. | get_sales_kpis | kpi-card | ok |
| D03 | period-compare | How did we do last quarter compared with the one before? | get_sales_kpis | kpi-card | ok |
| D04 | period-compare | Is revenue up or down this year versus last year? | get_sales_kpis | kpi-card | ok |
| D05 | forecast | What is our sales forecast for next quarter? | get_sales_kpis | kpi-card | ok |
| D06 | forecast | Roughly what should we expect to sell over the next three months? | get_sales_kpis | kpi-card | ok |
| D07 | pending | What is pending right now, any imports still running or a draft order waiting? | get_sales_kpis | kpi-card | ok |
| D08 | trend | Show me revenue by month as a chart. | get_sales_summary | sales-chart | ok |
| D09 | ranking | Chart our top products by revenue. | get_sales_summary | sales-chart | ok |
| D10 | ranking | Which customers bring in the most money? Show a ranking. | get_sales_summary | sales-chart | ok |
| D11 | breakdown | Break down sales by product for 2026. | get_sales_summary | sales-chart | ok |
| D12 | breakdown | Show me sales by customer for the first quarter of 2026. | get_sales_summary | sales-chart | ok |
| D13 | orders-lookup | List our latest orders. | list_orders | orders-table | ok |
| D14 | orders-lookup | Show orders from January 2026 in a table. | list_orders | orders-table | ok |
| D15 | orders-lookup | Which orders did customer cus_003 place? | list_orders | orders-table | ok |
| D16 | new-order | I want to place a new order. | show_order_form | order-form | ok |
| D17 | new-order | Open the order form so I can enter an order for a customer. | show_order_form | order-form | ok |
| D18 | report | Start the year-end sales report for 2026. | generate_sales_report | task-status | ok |
| D19 | report | Run the annual report for 2025 in the background. | generate_sales_report | task-status | ok |
| D20 | period-compare | Compare this month with last month in one view. | get_sales_kpis | kpi-card | ok |

No problems.

Not covered here: which tool the model really picks. Check that by hand in Claude and ChatGPT (see NOTES.md).
