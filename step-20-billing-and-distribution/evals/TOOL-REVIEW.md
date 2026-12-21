# Tool set review

The eval set checks each prompt on its own. This reviews the **whole** tool set for tools the model could mix up. These are proposals: nothing here changes until you decide, one row at a time.

| # | Tools that overlap | Why a model could confuse them | Proposal | Your decision |
| --- | --- | --- | --- | --- |
| 1 | `start_sales_report` and `generate_sales_report` | Both start the year-end report workflow. `generate_sales_report` (step 14) also returns a task handle and covers several years, so it does everything `start_sales_report` does. E17 and E16 test the pair. | Remove `start_sales_report`; keep `generate_sales_report` and `get_report_status`. | FILL IN: keep / merge / remove |
| 2 | `get_sales_summary`, `answer_business_question` and `list_orders` | "How did we do in March?" fits all three: a chart, a fixed question, or a list of orders. | Keep all three, and open each description with what it is *not* for (for example, `list_orders`: "individual orders, not totals"). | FILL IN |
| 3 | `list_recent_events` and `list_audit_logs` | "What's new?" or "what happened?" could mean business events or who called which tool. | Keep both, and say in each description what the other one is for. | FILL IN |
| 4 | `create_order`, `submit_draft` and `show_order_form` | Three ways to place an order. | Keep: they differ in workflow. Add "use when the user already gave the customer, products and quantities" to `create_order`. | FILL IN |

Overlap not worth changing: `subscribe_events` and `unsubscribe_events` are an obvious pair; `invite_member` and `remove_member` never compete.

When you change a description, re-run `npm run evals` and the manual pass, because a reworded description can silently change which tool the model picks.
