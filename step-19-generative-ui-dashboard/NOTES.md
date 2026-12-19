Live URL: https://learn-mcp-step-19.hussnainnazir.workers.dev/mcp

## What I Built

- Copied `step-18-deploy-and-test/` into `step-19-generative-ui-dashboard/`, renamed all identifiers to `learn-mcp-step-19`, set `compatibilityDate` to `2026-12-15`, and provisioned fresh Step 19 resources:
  - **Queues:** `learn-mcp-step-19-order-imports` (+ DLQ) and `learn-mcp-step-19-events` (+ DLQ), plus four more for staging
  - **Workflow:** `learn-mcp-step-19-sales-report` (and a staging copy)
  - **Reused (Hyperdrive limit):** D1 `76fbd51e-7c77-4311-b148-4632acc24aa6`, KV `3b1d6d4ec8354a5ab2d691a1ca56f914`, Hyperdrive `ee06c5a2565b49fd97bc7f775c22d535` and `f4cbed950fe84ee68996177241807962`, so staging shares data with production.
- Built the **5-widget dashboard library** in `widgets/`:
  - `ui://stockroom/kpi-card.html` (new): revenue and its change, orders, average order, top customer and product, run-rate and pending imports.
  - `sales-chart`, `orders-table`, `order-form`, `task-status`: the earlier screens, each now registered with a "use when" description.
- Added `get_sales_kpis` (`src/sales-kpis.ts`, `src/server.ts`). The model sends only a period name (`this_month`, `last_month`, `this_quarter`, `last_quarter`, `this_year`, `all_time`), never dates or a company. Periods count from the company's latest order date, and every query is scoped by the caller's `org_id`.
- Added a 10-intent map to `skills/monthly-sales-review/SKILL.md`, a 20-prompt dashboard eval (`npm run eval:dashboard`), `test/dashboard.test.ts`, the step 19 CI file ([../.github/workflows/step-19-ci.yml](../.github/workflows/step-19-ci.yml)) and updated docs.

## Verification

- `npm run typecheck`, `npm run check:arch` and `npm run check:env`: PASSED.
- `npm test`: PASSED, 22 files and 268 tests, including the pgvector tests. `test/dashboard.test.ts` covers the period maths, matching totals and tenant isolation.
- `npm run eval:dashboard`: PASSED, 20/20 prompts map to a real tool, real arguments and the widget it opens. `npm run evals`: PASSED, 30/30.
- Deployed staging (Version `e99b60c8-cd21-46c3-86a3-7910cedab10f`) and production (Version `19437001-40da-4b4b-8a79-6bf9a0ae39c2`). Both URLs return `401` without a login.
- Cross-client check in Claude (`claude-1.png` to `claude-4.png`) and ChatGPT (`chatgpt-1.png` to `chatgpt-8.png`), same two prompts in each. "How are we doing this quarter compared to last quarter?" called `get_sales_kpis` and opened the KPI card in both. Claude then opened the sales chart through `get_sales_summary`. ChatGPT drew its own line chart for the trend question and I did not see the connector's chart widget open there, so that part passed in Claude only. Both gave the same figures: Q4 so far PKR 657,040 against Q3 PKR 855,390 (down 23.2%).

## Where Generative UI Worked Well vs. Where a Fixed UI Is Better

- **Generative UI wins:** open questions like "how did we do last quarter?" go straight to the right screen with the numbers filled in. The person does not know which report to open, and the model does.
- **Fixed UI is better:** entering a multi-line order or changing settings. The model should open the form, not redesign it.
- **Limit I found:** the model chooses from what the descriptions say. If two screens sound alike it can pick the wrong one, so each description says when to use it and the evals check the map. ChatGPT also wrote 162 total orders, but its own table adds up to 172.

## In My Words

Stockroom's dashboard no longer makes managers hunt through screens. They ask a plain question, like how the quarter is going or what the trend looks like, and the assistant picks the right screen and fills it with live numbers from their own company.

## Reflection

- **What I learned:** how to build a small widget library where each screen has a clear description, and how a skill and an eval pin down which screen the model picks for each kind of question.
- **What was hard and how I got past it:** keeping the model from inventing dates or numbers, so `get_sales_kpis` takes only a period name. A stale generated widget file also broke my first typecheck, so I rebuilt the widgets first and re-ran every check.
- **What I will learn next on my own:** how to open two widgets for one question, and how to tune descriptions when Claude and ChatGPT pick differently.
