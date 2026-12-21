# Changelog

Newest first. Add a line for every deploy.

## 2026-12-20

- Step 21: capstone, Stockroom Inventory. Migration `0017_inventory.sql` (suppliers, stock items, append-only stock movements, purchase orders and lines, a purchase-order approval threshold). New tools: `list_stock`, `record_stock_movement`, `list_suppliers`, `get_inventory_kpis`, `show_reorder_form`, `create_purchase_order`, `get_purchase_order`, `list_purchase_orders`, `approve_purchase_order`, `receive_purchase_order`, `cancel_purchase_order`, `add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft`. Five screens (stock table, reorder form, purchase order card, KPI dashboard, plan card). Sales, imports, reports, events, tasks, policy search and skills were removed from this server. Free plan fix: the plan card draws no bar for a limit of 0. Billing carried over from step 20, now counting purchase orders as the heavy work. 151 tests.

## 2026-12-19

- Step 20: billing and distribution. Migration `0016_billing.sql` (plans, company plans, Stripe references, processed events), `CompanyUsage` Durable Object per company, plan gate at the start of every tool call, `get_my_plan` with plan card, `upgrade_plan` (Stripe Checkout, test mode), signed `/stripe/webhook`, run-time plan checks in imports and reports, `npm run stripe:setup`, architecture rule 4c, 8 billing attack tests, `DISTRIBUTION.md`.

## 2026-12-15

- Step 19: generative UI dashboard. New `get_sales_kpis` tool and KPI card, shared widget parts, widget descriptions, 10-intent map in the monthly-sales-review skill, 20-prompt `eval:dashboard`.

## 2026-12-13

- Step 19: staging and production environments, CI with an eval gate, test plan and release checklist.
