Live URL: https://learn-mcp-step-13.hussnainnazir.workers.dev/mcp

# Step 13 Notes - Durable Jobs with Cloudflare Workflows

## What I Built

- Copied `step-12-queues/` into `step-13-cloudflare-workflows/`, renamed everything to `learn-mcp-step-13`, and set up the resources on the second Cloudflare account:
  - Reused step 11's D1, KV, Neon branches and Hyperdrive configs, since the new tables are additive and earlier steps keep working
  - New queues `learn-mcp-step-13-order-imports` and `learn-mcp-step-13-order-imports-dlq`, so step 13 never takes step 12's messages
  - Cloudflare Workflow `SalesReportWorkflow`, declared with `exports.workflow({ name: "learn-mcp-step-13-sales-report" })` and started through the Worker's own `exports`
- Applied migration `0012_sales_reports.sql` (`report_runs` and `sales_reports`) with forced RLS (`USING` + `WITH CHECK`), a composite `(org_id, run_id)` primary key and `TRUNCATE` revoked, on both the shared and the enterprise database.
- Built `SalesReportWorkflow` in `src/sales-report.ts` with durable named steps:
  - `mark-running`: checks the starter is still a member, then marks the run `running`.
  - `read-sales-page-<n>`: reads 200 orders at a time through the tenant router and returns small partial totals instead of raw rows.
  - `compute-report`: adds the pages up into totals by month, product and customer, in cents.
  - `save-draft-report`: an idempotent upsert on `(org_id, run_id)`, so a retry never makes a second report.
  - `wait-for-approval`: `step.waitForEvent` for `report-approval` with a 7 day timeout; it uses no CPU while it waits, and a timeout marks the run `expired`.
  - `publish-report`: re-checks live D1 membership and the `admin` role of the approver, and the starter's membership, right before publishing; it refuses with a reason if either was lost.
- Registered three MCP tools in `src/server.ts`: `start_sales_report`, `get_report_status` and `approve_report` (admins only). The Workflow carries the Step 7 tenant envelope, and the tools only find runs in the caller's own company.

## Verification

- `npm run typecheck` (`cf workers types && tsc`) passed with 0 errors.
- `npm test` passed: 15 test files, 190/190 tests, including `test/salesreport.test.ts` (report maths, a replayed run making one report, an approver who is no longer an admin, an approver demoted after approving, a starter who left, another company's run being invisible, and a full start, approve and publish run through the local Workflow engine).
- Deployed to `https://learn-mcp-step-13.hussnainnazir.workers.dev/mcp`.
- Tested in **Claude** and **ChatGPT**:
  - `claude.png`: `start_sales_report` -> `rep_8009aa2f5673`, `get_report_status` reaching `awaiting_approval` with the 2026 draft (171 orders, 2,320 units, revenue 2,852,250), then `approve_report` and `published` with the same figures.
  - `chatgpt.png`: `start_sales_report` -> `rep_b69fd906a01a`, `get_report_status` reaching `awaiting_approval`, then `approve_report` and `published` (Workflow status `complete`).

## In My Words

Stockroom can now build a full year-end sales report in the background and hold it until a manager approves it. If something crashes along the way, the job picks up where it stopped, and anyone in the company can ask for its progress. Before publishing, the server checks again that the approver is still an admin.

## Reflection

- **What I learned:** To use Cloudflare Workflows to run a long job as named, saved steps that survive crashes, with a pause that waits for a manager's approval.
- **What was hard and how I got past it:** Failed steps get retried, so each step had to give the same result if it ran twice. I used upserts and returned small partial totals instead of raw rows.
- **What I will learn next on my own:** How to handle approvals that never arrive, such as reminders before the timeout, and how the standard Tasks feature improves on checking progress by hand.
