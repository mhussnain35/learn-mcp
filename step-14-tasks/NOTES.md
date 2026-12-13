Live URL: https://learn-mcp-step-14.hussnainnazir.workers.dev/mcp

## What I Built

- Copied `step-13-cloudflare-workflows/` into `step-14-tasks/`, updated all identifiers to `learn-mcp-step-14`, and reused the account 2 resources from steps 11 to 13:
  - D1 `learn-mcp-step-11-auth` (`76fbd51e-7c77-4311-b148-4632acc24aa6`)
  - KV `3b1d6d4ec8354a5ab2d691a1ca56f914`
  - Hyperdrive (caching off): shared `ee06c5a2565b49fd97bc7f775c22d535` and dedicated `f4cbed950fe84ee68996177241807962`
  - Queues: `learn-mcp-step-14-order-imports` and `learn-mcp-step-14-order-imports-dlq`
  - Cloudflare Workflow: `learn-mcp-step-14-sales-report` (`SalesReportWorkflow`)
- Applied migration `0013_task_progress.sql` adding `report_years`, `progress_percent`, `progress_message` and `input_request` to `report_runs`, and the `input_required` and `cancelled` statuses.
- Implemented the **MCP Tasks** adapter (`src/tasks.ts`) by hand, because the SDK (v2.4.0) has no Tasks runtime:
  - Answers `tasks/get`, `tasks/update` and `tasks/cancel` before the MCP handler, and advertises `io.modelcontextprotocol/tasks` in `server/discover`.
  - Offers `generate_sales_report` as a task only to clients that declare the extension; everyone else gets a normal tool that returns the run ID, and `start_sales_report`, `get_report_status` and `approve_report` still work.
  - A report over more than one year moves to `input_required` (`step.waitForEvent` "wait-for-large-report-confirm"); `tasks/update` answers it, and the task is cancelled if the starter left the company, someone else answered, or no one answered in a day.
  - Enforces tenant ownership on `tasks/get`, `tasks/update` and `tasks/cancel`: another company's task ID gets the same "Task not found." as one that never existed. Cancel ends the Workflow run.
- Built the `TaskStatus` React widget (`widgets/task-status.tsx`, `ui://stockroom/task-status.html`) with a progress bar, status, and the finished report's totals and monthly revenue.

## Client Support Status

- **Claude:** Did not send the Tasks extension, so it used the fallback: `generate_sales_report` as a normal tool, then `get_report_status` and `approve_report`. A two-year report stopped at `input_required` because Claude has no way to answer the confirm question here.
- **ChatGPT:** Does not use the Tasks extension either; it used the same fallback tools and the `TaskStatus` widget. It only offered the `year` argument, so the two-year test was not run there.

## Verification

- `npm run typecheck` passed (`cf workers types && tsc`, 0 errors).
- `npx vitest run` passed: 16 test files, 203/203 tests, including `test/tasks.test.ts` (task handle and status mapping, `input_required` answered and declined, cancel ends the Workflow run, another company's task ID refused, user removed while the task waits gets cancelled).
- Deployed to `https://learn-mcp-step-14.hussnainnazir.workers.dev/mcp`.
- Tested in **Claude** (company A, run `rep_fe139b0f0f7f`) and **ChatGPT** (company B, run `rep_15e2772a1387`):
  - `claude.png`: `generate_sales_report` and `approve_report` in Claude, with the `TaskStatus` widget going from `Queued` to `Published` (`100%`, 171 orders, 2,320 units, revenue 2,852,250). A second run, `rep_b2808657e8c5`, covered two years and stayed at `input_required`.
  - `chatgpt.png`: `generate_sales_report` and `approve_report` in ChatGPT, ending `Published` with the workflow complete (same totals).

## In My Words

A sales report can take a while, so Stockroom now hands back a task right away and the app can follow its progress, answer a question it asks, and cancel it. Each task belongs to its company, so no one can look up another company's report by guessing an ID.

## Reflection

- **What I learned:** How a long job can hand back a task right away, ask the user one question while it waits, and be cancelled, and that the SDK had no support for this so I had to answer the Tasks messages myself.
- **What was hard and how I got past it:** Keeping one company from seeing another's task, so every lookup is made inside the caller's company and a foreign ID gets the same "not found" as a missing one.
- **What I will learn next on my own:** How clients like Claude and ChatGPT will start sending the Tasks extension, and how to show the question to the user when they do.
