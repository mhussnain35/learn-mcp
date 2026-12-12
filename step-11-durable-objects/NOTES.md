Live URL: https://learn-mcp-step-11.hussnainnazir.workers.dev/mcp

# Step 11 Notes - Per-User State with Durable Objects

## What I Built

- **`UserState` Durable Object (`src/user-state.ts`, `src/user-state-client.ts`):** Added a SQLite-backed Cloudflare Durable Object class, exported from `src/index.ts` and declared in `cloudflare.config.ts` with `exports.durableObject({ storage: "sqlite" })` (the Worker reaches its own class through `exports` from `cloudflare:workers`, so there is no binding to name). Every user gets their own strongly consistent instance named `org:<orgId>:user:<userId>` via `tenantObjectName` from the verified OAuth token, never from tool input. The `/mcp` handler stays completely stateless (`createMcpHandler`). The class is looked up on every call, because reading `exports.UserState` once at module load returned `undefined` in the deployed Worker.
- **Multi-call draft order tools (`src/draft.ts`, `src/server.ts`):**
  - `add_to_draft`: validates the product (and optional customer) inside `forTenant`, then adds or merges the line in the user's `UserState` object (up to 20 lines) and sets a 24-hour clean-up alarm.
  - `view_draft` (read-only): shows the user's current draft items, customer, notes and estimated PKR total.
  - `clear_draft` (`destructiveHint: true`): discards only the draft, never saved orders.
  - `submit_draft` (`idempotentHint: true`): validates the draft and saves it to Neon through `createOrder` with a fixed id (`SO-<year>-D<draftId>`), so a retry after a network error returns the order that is already saved instead of a duplicate. It clears the draft only after the order is saved (`clearDraftIfId`).
- **Exact per-user write rate limit:** `enforceWriteLimit` runs at the start of every write tool (`create_order`, `add_to_draft`, `clear_draft`, `submit_draft`, `update_company_settings`, `add_policy_document`, `update_company_playbook`, `invite_member`, `remove_member`), allowing at most **20 write calls per user per rolling 60 seconds** with a sliding window inside `UserState`. Past that it returns a clear, recoverable `RATE_LIMITED` error that says how many seconds to wait and not to retry sooner. Read tools are never limited.
- **24-hour stale-draft alarm:** `UserState.alarm()` calls `expireStaleDraft()` to delete a draft left untouched for 24 hours. When no requests arrive, the object can be evicted from memory while its SQLite storage and the scheduled alarm stay saved.
- **Second free Cloudflare account (`hussnainnazir.workers.dev`):** Account 1 reached the free limit of 10 Hyperdrive configs (steps 06 to 11 used all 10), so step 11 has its own D1, KV and two Hyperdrive configs on a second free account, and steps 04 to 10 stay live and untouched on account 1. Step 11 adds no tables, so its enterprise Hyperdrive points at the existing enterprise Neon database from step 10.

## Verification

- `npm run typecheck` (`cf workers types && tsc`): passed with 0 errors.
- `npm test` (`vitest run`): **161 / 161** tests passed in 13 files (`test/userstate.test.ts` 10/10 including 30 truly simultaneous `checkRate` calls letting exactly 20 through, separate drafts per user, a retry returning the same saved order, `RATE_LIMITED` from a real write tool while read tools stay free, and 24-hour alarm expiry; `test/rls.test.ts` 39/39; `test/sales.test.ts` 20/20; `test/tenancy/cross-tenant.test.ts` 16/16; `test/cimd-fetch.test.ts` 15/15; `test/search.test.ts` 14/14; `test/orders.test.ts` 9/9; `test/policies.test.ts` 9/9; `test/skills.test.ts` 8/8; `test/auth.test.ts` 7/7; `test/widgets.test.ts` 6/6; `test/tenancy/helpers.test.ts` 5/5; `test/migrations.test.ts` 3/3).
- Deployed to Cloudflare Workers: `https://learn-mcp-step-11.hussnainnazir.workers.dev/mcp`.
- Found one bug that only showed after deploy: the draft tools failed with "Cannot read properties of undefined (reading 'getByName')" while every test passed, so I moved the `exports.UserState` lookup inside the function and redeployed.
- Tested in **Claude** (`claude.png`, company A): started a draft for Bahawalpur Mart (`cus_003`) with 2 x Banaspati Ghee, added 1 x Black Tea 950g and the note "deliver Friday", viewed it (PKR 3,370) and submitted it as order `SO-2026-D79C107CC4D`. In a second chat (`claude.png`) I asked for 30 `add_to_draft` calls at the same moment: **20 succeeded and 10 returned `RATE_LIMITED`**, with a wait of 26 down to 11 seconds, and the draft grew by exactly 20 units.
- Tested in **ChatGPT** (`chatgpt.png`, company B): built the same draft across messages and submitted it as order `SO-2026-D89D38DB589` (PKR 3,370, note "deliver Friday"). Its 25 calls ran one after another over more than a minute, so all 25 completed because the 60-second window kept refilling. The unit test with 30 simultaneous calls is the exact proof of the limit.

## In My Words

Stockroom now lets a sales rep build an order over several messages, adding items, reviewing the draft and submitting it when ready, without losing progress between chats. It also limits how fast each user can make changes, so one runaway script can't flood the system, alongside the sales reports, policy search, company playbook and skills from the earlier steps.

## Reflection

- **What I learned:** Using a Durable Object to give each signed-in user a private place for a draft order and an exact rate-limit count, instead of keeping state in the stateless Worker.
- **What was hard and how I got past it:** The draft tools worked in tests but failed after deploy because the Durable Object class was read too early, so I looked it up on every call. I also ran out of free Hyperdrive configs and moved step 11 to a second Cloudflare account.
- **What I will learn next on my own:** To test draft expiry and rate limits under real load, and to decide when to use a Durable Object, KV or Neon for different kinds of data.
