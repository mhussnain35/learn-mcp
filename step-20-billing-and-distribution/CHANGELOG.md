# Changelog

Newest first. Add a line for every deploy.

## 2026-12-19

- Step 20: billing and distribution. Migration `0016_billing.sql` (plans, company plans, Stripe references, processed events), `CompanyUsage` Durable Object per company, plan gate at the start of every tool call, `get_my_plan` with plan card, `upgrade_plan` (Stripe Checkout, test mode), signed `/stripe/webhook`, run-time plan checks in imports and reports, `npm run stripe:setup`, architecture rule 4c, 8 billing attack tests, `DISTRIBUTION.md`.

## 2026-12-15

- Step 19: generative UI dashboard. New `get_sales_kpis` tool and KPI card, shared widget parts, widget descriptions, 10-intent map in the monthly-sales-review skill, 20-prompt `eval:dashboard`.

## 2026-12-13

- Step 19: staging and production environments, CI with an eval gate, test plan and release checklist.
