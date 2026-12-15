Live URL: https://learn-mcp-step-17.hussnainnazir.workers.dev/mcp

## What I Built

- Copied `step-16-security-hardening/` into `step-17-testing-and-observability/`, updated all identifiers to `learn-mcp-step-17`, and set up the Step 17 resources:
  - Reused the account 2 D1 database, KV namespace and both Hyperdrive configs (query caching off)
  - Queues: `learn-mcp-step-17-order-imports` (+ DLQ) and `learn-mcp-step-17-events` (+ DLQ)
  - Workflow: `learn-mcp-step-17-sales-report`
- Added structured observability (`src/observability.ts`, `observability` block in `cloudflare.config.ts`, [OBSERVABILITY.md](./OBSERVABILITY.md)):
  - `logToolCall`: structured JSON logs without secrets or personal data (argument names only, never values).
  - `withSpan`: timed spans (`db.forTenant`, `queue.publish_events`, `workflow.start_sales_report`) keyed by `traceId`.
- Defined architectural boundaries in [ARCHITECTURE.md](./ARCHITECTURE.md) and enforced them in CI (`ci/step-17-ci.yml`) via [scripts/check-architecture.sh](./scripts/check-architecture.sh).
- Built the 30-prompt eval set in [evals/prompts.json](./evals/prompts.json), runner [scripts/evals.ts](./scripts/evals.ts) (`npm run evals`), and results table [evals/results.md](./evals/results.md).
  - Note: The live Claude API eval was skipped because no `ANTHROPIC_API_KEY` is configured (zero-cost workflow); offline validation passed `30/30` prompts and manual passes were completed in Claude and ChatGPT.
- Reviewed the whole tool set for overlaps in [evals/TOOL-REVIEW.md](./evals/TOOL-REVIEW.md). The one real overlap is `start_sales_report` and `generate_sales_report`; I proposed removing `start_sales_report` and left all tools unchanged for this submission.

## Deliberate Architecture Check Failure

Temporarily added `import { Client } from "pg";` to `src/orders.ts` and ran `npm run check:arch`:

```text
FAIL [Rule 2: only src/router.ts imports the database driver as a value]:
src/orders.ts:1:import { Client } from "pg";
Architecture check FAILED (1 rule violation(s)).
```

After undoing that edit, `npm run check:arch` passed:

```text
Architecture check PASSED (all boundary rules satisfied).
```

## Verification

- `npm run check:arch` passed.
- `npm run typecheck` passed (`cf workers types && tsc`, 0 errors).
- `npm test` passed (it ran before the deploy), including `test/observability.test.ts` and `test/evals.test.ts`.
- `npm run evals` passed (`30/30` offline prompt-to-tool validation).
- Deployed to `https://learn-mcp-step-17.hussnainnazir.workers.dev/mcp`.
- Tested in **Claude** (`claude.png`) and **ChatGPT** (`chatgpt.png`): `get_sales_summary` rendered the Sales Revenue Chart (`PKR 2,853,470`, `172` orders), `list_orders` showed the 10 newest orders, and `remove_member` returned `CONFIRMATION_REQUIRED` with nothing changed.
- **Cloudflare Observability** (`observability.png`): `learn-mcp-step-17` Observability -> Events view showing `675` Success and `0` Errors, and a structured `tool_call` log line (`remove_member`, `outcome: error`, `errorType: CONFIRMATION_REQUIRED`, `durationMs: 934`, `argKeys: ["email"]`) with no email or result text.

## In My Words

Stockroom now has a safety net for its weekly changes. Automated tests and 30 sample prompts check that the assistant still picks the right tools, and detailed logs show which tool ran, how long it took and where something broke. The server behaves the same for your team, but a reworded tool description or a bad update should now be caught before customers notice.

## Reflection

- **What I learned:** that tests catch broken code, evals catch the model picking the wrong tool, and structured logs and traces show what happened once real users call the server.
- **What was hard and how I got past it:** Structured logs showed up in Cloudflare as separate fields with a blank Message column, so I added the `tool`, `outcome` and `traceId` fields as columns to read them.
- **What I will learn next on my own:** how to track eval results over time, set alerts on error rates and slow tool calls, and run the live Claude API eval on every release.
