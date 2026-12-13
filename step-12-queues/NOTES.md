Live URL: https://learn-mcp-step-12.hussnainnazir.workers.dev/mcp

# Step 12 Notes - Background Work with Queues

## What I Built

- **Queues and dead-letter queue (`cloudflare.config.ts`):** Created `learn-mcp-step-12-order-imports` (bound as `ORDER_IMPORTS_QUEUE`) and `learn-mcp-step-12-order-imports-dlq` with `maxBatchSize: 2`, `maxBatchTimeout: 5`, `maxRetries: 3` and `retryDelay: 10`, declared with `triggers.queue(...)`. Both names carry the step number so Step 12 never shares a queue or steals messages from another step.
- **Imports schema under forced RLS (`db/migrations/0011_order_imports.sql`):** Added `imports` (`org_id`, `import_id`, `user_id`, `total_rows`, `refusal_reason`) and `import_rows` (`org_id`, `import_id`, `row_number`, `status`, `order_id`, `error_reason`) with forced row-level security (`USING` plus `WITH CHECK`), `TRUNCATE` revoked and least-privilege grants to `stockroom_app`. Progress is counted from `import_rows`, so no counter can race. Applied to both the shared and the enterprise database.
- **`bulk_import_orders` (`src/imports.ts`, `src/server.ts`):** Checks the CSV header (`customerId,productId,quantity,orderDate`) and the size limits (256 KB, 1,000 rows), records the import in Neon, splits the rows into batches of 50 wrapped in the Step 7 tenant envelope (`{ orgId, userId, requestId }`), sends them to `ORDER_IMPORTS_QUEUE`, and returns an `importId` straight away. It counts against the 20-writes-a-minute `UserState` limit from Step 11.
- **Idempotent queue and dead-letter consumers (`src/index.ts` `queue()`, `src/imports.ts`):**
  - Checks at run time that the user is still a member of the company (D1), and if not, marks the import refused with a reason and writes nothing.
  - Uses deterministic `IMP-<import>-R<row>` order IDs, `ON CONFLICT DO NOTHING` on `(org_id, import_id, row_number)` and one `SAVEPOINT` per row, so a message delivered twice never makes a duplicate order and one bad row never spoils the good rows in its batch.
  - Retries only real system errors; a bad row (unknown customer, bad quantity) is recorded as failed with its reason and the batch carries on.
  - The dead-letter consumer marks the rows of a batch that ran out of retries as failed, so an import always finishes instead of hanging.
- **`get_import_status`:** A read-only tool that only shows imports started by the signed-in user in their own company (the query filters on `org_id` and `user_id`). It returns `status`, `finished`, `rowsDone`, `rowsFailed` and up to 10 failed rows with reasons.
- **Looking ahead - file uploads:** Today `bulk_import_orders` takes the CSV as text, which passes through the model's context, so it is capped at 256 KB and 1,000 rows with a clear error. Once clients support MCP's experimental File Uploads extension, the tool would return a pre-signed Cloudflare R2 upload URL under an `org:<orgId>:imports/<importId>.csv` key, the client would upload the file straight to R2 over HTTPS, and the queue consumer would read batches from R2, so the CSV bytes never pass through the model.
- **Reused step 11 resources:** To save time, Step 12 reuses Step 11's D1, KV, Neon branches and Hyperdrive configs on the second Cloudflare account. The new tables are additive, so Step 11 keeps working. Only the two queues are new.

## Verification

- `npm run typecheck` (`cf workers types && tsc`): passed with 0 errors.
- `npm test` (`vitest run`): **173 / 173** tests passed in 14 files (`test/imports.test.ts` 12/12 including CSV checks, row problems, the consumer importing good rows and reporting bad ones, the same message delivered three times making no extra orders, progress across three batches, a removed user being refused, dead-letter marking, and another company's user or a forged message touching nothing; `test/rls.test.ts` 39/39 with both new tables; `test/sales.test.ts` 20/20; `test/tenancy/cross-tenant.test.ts` 16/16; `test/userstate.test.ts` 10/10).
- Deployed to Cloudflare Workers (second account): `https://learn-mcp-step-12.hussnainnazir.workers.dev/mcp`.
- Tested in **Claude** (shared tier) and **ChatGPT**, both with the same 5-row CSV:
  - `claude.png`: `bulk_import_orders` queued import `imp_ae229de1ef15`, then `get_import_status` showed `completed_with_errors`: 3 rows imported and 2 failed, row 3 (customer `cus_unknown` not found) and row 4 (quantity -4 must be a whole number from 1 to 1000).
  - `chatgpt.png`: import `imp_5b2ecec6b610` finished as `completed_with_errors` with 3 rows imported and 2 failed, the same two rows and reasons as in Claude.

## In My Words

Stockroom can now import a whole file of old orders in the background while the chat keeps working. You get an import ID straight away, can ask for progress later, and see which rows failed and why, while the good rows are still saved. It also keeps draft orders, sales reports, policy search and company rules, all separate for each business.

## Reflection

- **What I learned:** Using Cloudflare Queues to run a large import in the background, with a tool that queues batches and a consumer that saves them to Neon and records every row.
- **What was hard and how I got past it:** A queue can deliver the same message twice, and in my own tests the local queue ran a batch at the same moment my test did. I made each write safe to repeat by keying it on the import and row number, with a fixed order ID, so retries never make duplicate orders.
- **What I will learn next on my own:** How uploads of files straight to storage could replace sending a CSV through the model, and how Workflows (step 13) suit jobs that run in ordered steps.
