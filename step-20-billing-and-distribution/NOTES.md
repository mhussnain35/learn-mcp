Live URL: https://learn-mcp-step-20.hussnainnazir.workers.dev/mcp

## What I Built

- Copied `step-19-generative-ui-dashboard/` into `step-20-billing-and-distribution/`, updated all identifiers to `learn-mcp-step-20`, set `compatibilityDate` to `2026-12-19`, and provisioned the Step 20 resources:
  - **Neon:** the same shared database, with migration `0016_billing.sql` (plans, company plans, Stripe references, processed events) applied by `db:migrate:all`
  - **Queues:** `learn-mcp-step-20-order-imports` and `learn-mcp-step-20-events` (+ DLQs), plus `-staging` copies
  - **Durable Objects:** `UserState` and the new `CompanyUsage` (`org:<orgId>` via `tenantObjectName`)
  - **D1, KV and Hyperdrive:** reused from step 19 (Hyperdrive limit), so staging shares data with production
- Implemented three plans in Neon (`free`: 200 calls a month, no reports or imports; `pro`: 3,000 calls, 40 heavy runs, US$29; `team`: 30,000 calls, 400 heavy runs, US$99) and Stripe Checkout in test mode:
  - `upgrade_plan` is admin only and records the session ID against the company in `billing_refs`.
  - `POST /stripe/webhook` verifies the signature on the raw body, finds the company through one narrow lookup function, sets it with the router helper, and changes the plan. It never reads metadata.
  - Each event ID is stored once, and an older event never undoes a newer one.
- Added the plan gate at the start of every tool call. `CompanyUsage` counts one call at a time and a limit returns a `PLAN_LIMIT` message with the reset date. Imports and reports check the plan again from Neon when they run.
- Added `get_my_plan` and `upgrade_plan` with a plan card widget (no checkout inside, only a button that opens Stripe outside the chat), `scripts/stripe-setup.ts`, architecture rule 4c, and [DISTRIBUTION.md](./DISTRIBUTION.md).

## Verification

- `npm run typecheck`, `npm run check:arch` (rules 1 to 7 and 4c) and `npm run check:env`: PASSED.
- `npm test`: PASSED (23 files, 290 tests, including `test/billing.test.ts`: non-admin upgrade refused, metadata naming company B changes only A, repeated event applies once, older event ignored, 20 concurrent calls stop at the limit, cancellation stops a queued import).
- `npm run evals`: PASSED (`30/30`). `npm run eval:dashboard`: PASSED (`20/20` plus 6 billing prompts).
- Production Version ID `d044ba17-b900-42fa-8668-71728be542cd`, staging `8ec090af-97fe-40cd-acb3-49a776ed0a57`. Both return 401 without a token.
- Cross-client testing in **Claude** (`claude-1.png` to `claude-5.png`) and **ChatGPT** (`chatgpt-1.png` to `chatgpt-6.png`) with a Stripe test purchase in each: `get_my_plan` showed Free (0 of 200), the report was refused, the Stripe link and card button appeared, the plan stayed Free until the webhook, then showed Pro and the report started.
- Not done: no URL-mode or form-mode elicitation (plain link instead); Team was never bought; the staging webhook was not used; the ChatGPT listing mode has no test; the plan card shows a full bar for "not included"; `eval:retrieval` was not run; nothing was submitted to a directory.

## In My Words

Stockroom can now charge. Each company has a plan in Neon, the server counts its calls and refuses work past the limit, and only Stripe's signed webhook can change the plan.

## Reflection

- **What I learned:** how to meter usage per company in a Durable Object, and how to trust a webhook by its signature and a server-side record instead of its metadata.
- **What was hard and how I got past it:** the webhook has no signed-in user and row-level security hides every row, so I used one narrow lookup function and tested that other companies' rows stay hidden.
- **What I will learn next on my own:** the Stripe customer portal, real URL-mode elicitation, and going live with a custom domain and reviewed terms.

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 A, 7 C, 8 D, 9 D, 10 A, 11 C, 12 B, 13 D, 14 C, 15 B
