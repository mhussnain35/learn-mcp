Live URL: https://learn-mcp-step-16.hussnainnazir.workers.dev/mcp

## What I Built

- Copied `step-15-events/` into `step-16-security-hardening/`, updated all identifiers to `learn-mcp-step-16`, and reused the account 2 resources from steps 11 to 15:
  - D1 `learn-mcp-step-11-auth` (`76fbd51e-7c77-4311-b148-4632acc24aa6`) and KV `3b1d6d4ec8354a5ab2d691a1ca56f914`
  - Hyperdrive (`--caching-disabled=true`): shared (`ee06c5a2565b49fd97bc7f775c22d535`) and dedicated (`f4cbed950fe84ee68996177241807962`)
  - Neon Migration `0015_audit_log.sql` (`audit_log`, forced RLS, insert and read only)
  - Queues: `learn-mcp-step-16-order-imports` (+ DLQ) and `learn-mcp-step-16-events` (+ DLQ)
  - Workflow: `learn-mcp-step-16-sales-report`
- Wrote the threat model and risk-to-test table in [SECURITY.md](./SECURITY.md) (R1 to R11).
- Checked token handling (signature, issuer, audience, expiry) and stale authority in reports, tasks, imports and events with tests.
- Added sealed confirmation (`src/security.ts`, guard in `src/server.ts`) for `add_policy_document`, `clear_draft`, `remove_member`, `update_company_playbook` and `update_company_settings`. The first call returns `CONFIRMATION_REQUIRED` and a token from MCP SDK v2 `createRequestStateCodec`, bound to `{ orgId, userId, tool, argsHash }` with a 5-minute TTL. A changed, expired, tampered or cross-company token is refused.
- Added `redactSecrets` on every error, a `DATA_NOTICE` on tool results that show company text, and the `audit_log` with the admin tool `list_audit_logs` (user, tool, time and outcome, never arguments).

## Verification

- `npm run typecheck` passed (`cf workers types && tsc`, 0 errors).
- `npx vitest run` passed: 18 test files, 230/230 tests, including `test/security.test.ts` (15 tests: forged, unsigned and expired tokens, changed, expired, tampered and cross-company confirmations, injected customer name, bad input, redaction, append-only audit log).
- Deployed to `https://learn-mcp-step-16.hussnainnazir.workers.dev/mcp`.
- Tested in **Claude** (company A) and **ChatGPT** (company B):
  - `claude.png`: `update_company_settings` -> `CONFIRMATION_REQUIRED`, then saved with the token, then `sales_threshold` 5 with the same token -> `CONFIRMATION_REFUSED`, `list_audit_logs` showing `confirmation_required`, `ok` and `confirmation_refused`, and `get_sales_summary` still working.
  - `chatgpt.png`: `CONFIRMATION_REQUIRED` -> reused token refused -> `list_audit_logs` showing both outcomes with no settings values.

## In My Words

Stockroom is now safer to show a retailer's security team. Risky actions such as removing a member or changing settings need a one-time confirmation tied to the exact person, company and change, and admins can read a log of who used which tool. The log holds no secrets or personal details.

## Reflection

- **What I learned:** how to threat-model an MCP server and fix each risk with a test, including a signed confirmation for destructive tools and a log that holds no secrets.
- **What was hard and how I got past it:** making sure a confirmation can't be reused for a different change, so the token is bound to the company, user, tool and exact arguments, and I tested that a changed or foreign token is refused.
- **What I will learn next on my own:** how to return the in-protocol confirmation form once Claude and ChatGPT support it, and how to alert on repeated refusals.
