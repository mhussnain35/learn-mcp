Live URL: https://learn-mcp-step-18.hussnainnazir.workers.dev/mcp

## What I Built

- Copied `step-17-testing-and-observability/` into `step-18-deploy-and-test/`, updated all identifiers to `learn-mcp-step-18`, set `compatibilityDate` to `2026-12-13`, and set up two environments:
  - **Production (`learn-mcp-step-18`):**
    - Queues: `learn-mcp-step-18-order-imports` (+ DLQ) and `learn-mcp-step-18-events` (+ DLQ)
    - Workflow: `learn-mcp-step-18-sales-report`
    - Secret: `BETTER_AUTH_SECRET`, passed once with `--secrets-file`
  - **Staging (`learn-mcp-step-18-staging`):**
    - Queues: `learn-mcp-step-18-staging-order-imports` (+ DLQ) and `learn-mcp-step-18-staging-events` (+ DLQ)
    - Workflow: `learn-mcp-step-18-staging-sales-report`
    - Secret: its own `BETTER_AUTH_SECRET`, generated for staging only
  - **Reused:** D1 `76fbd51e-7c77-4311-b148-4632acc24aa6`, KV `3b1d6d4ec8354a5ab2d691a1ca56f914` and Hyperdrive `ee06c5a2565b49fd97bc7f775c22d535` / `f4cbed950fe84ee68996177241807962` (caching off), because the Cloudflare account is at its free limit for Hyperdrive configs. Staging therefore shares auth and business data with production, so staging uses test companies only (noted in [RELEASE_CHECKLIST.md](./RELEASE_CHECKLIST.md)).
- Configured both environments in one `cloudflare.config.ts`, picked with `cf deploy --mode`, and added `deploy:staging` and `deploy:production` scripts in [package.json](./package.json). Queue and workflow names come from the Worker name, and the queue handlers match on the name's ending, so staging never takes production's messages.
- Added `scripts/check-environments.sh` (`npm run check:env`), which dry-runs each environment and fails if they share a queue or a public URL, plus architecture rule 7 (no connection string with a password in `src/` or the config).
- Extended CI/CD in [../.github/workflows/step-18-ci.yml](../.github/workflows/step-18-ci.yml):
  - `verify` runs `typecheck`, `check:arch`, `check:env`, `test` and `evals` on every push and pull request.
  - `deploy-staging` deploys `learn-mcp-step-18-staging` on pushes to `main`.
  - `eval-staging` runs `scripts/evals.ts` against staging with `MIN_EVAL_PASS_RATE=0.90` and blocks promotion on regression.
  - `deploy-production` requires manual approval through the GitHub `production` environment.
- Added the cross-client test plan ([TEST_PLAN.md](./TEST_PLAN.md)), the release and rollback checklist ([RELEASE_CHECKLIST.md](./RELEASE_CHECKLIST.md)) and [CHANGELOG.md](./CHANGELOG.md).

## Verification

- `npm run check:arch`: PASSED (all boundary rules satisfied).
- `npm run check:env`: PASSED (staging and production use different queues and URLs).
- `npm run typecheck`: PASSED (`cf workers types && tsc`, 0 errors).
- `npm test`: PASSED (21 test files, 252/252 tests passed in the Workers runtime).
- `npm run evals`: PASSED (`30/30` offline prompt-to-tool validation against `src/server.ts`).
- Deployed staging (`https://learn-mcp-step-18-staging.hussnainnazir.workers.dev/mcp`, Version `f192f7d4-9484-4b5c-8fef-9e747dd956ff`) and production (`https://learn-mcp-step-18.hussnainnazir.workers.dev/mcp`, Version `9ad14b20-6cd5-487a-9d6b-d7138d1a9e12`).
- Practice rollback on staging: uploaded Version `2ed9f5ce-60bf-40c5-97fc-21aa3833f167` and rolled back to `f192f7d4-9484-4b5c-8fef-9e747dd956ff` (deployment `ca5fba23-cf5d-4f42-a492-f95f0759bcb9`).
- Cross-client testing in **Claude** (`claude.png`) and **ChatGPT** (`chatgpt.png`): verified `list_my_companies`, `list_orders` (Sales Orders widget, 172 orders), `get_sales_summary` (Sales Revenue Chart widget, PKR 2,853,470) and `search_sales_policy` (returns policy cited by line) on `https://learn-mcp-step-18.hussnainnazir.workers.dev/mcp`. Each company returned its own policy text and latest orders, and the audit log showed the new calls. `remove_member` was not re-run because each company has one admin; its step 17 `CONFIRMATION_REQUIRED` entry is still in the log.

## In My Words

Stockroom can now go live for paying customers without every change landing on them. Updates go to a staging copy first, where automated checks and a test plan in each AI app catch problems, and a person approves the move to production. If something still slips through, one rollback command puts the last good version back.

## Reflection

- **What I learned:** how to ship a remote MCP server safely with separate staging and production environments, secrets per environment, a CI gate that runs the tests and evals before a person approves production, and a one-step rollback.
- **What was hard and how I got past it:** the first production deploy uploaded the Worker and then died with `fetch failed` before the queue and workflow triggers were attached, so I re-ran the same command and it finished.
- **What I will learn next on my own:** how to add a custom domain with the matching OAuth token audience, fully separate staging data, and alerts on production error rates and latency.
