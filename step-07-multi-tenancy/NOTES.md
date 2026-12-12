Live URL: https://learn-mcp-step-07.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 07 Notes — Multi-Tenant MCP Servers and Databases

## What I Built

- **Hybrid multi-tenant architecture (`TENANCY.md`):** Shared tables with forced RLS for small distributors (`shared` tier → `HYPERDRIVE`, the Neon `step-07` branch) and a separate Neon project, `stockroom-enterprise`, for the large retailer (`dedicated` tier → `HYPERDRIVE_ENTERPRISE`), both running the same numbered migrations (`0001`–`0007`) with their own `stockroom_app` password and query caching off.
- **Single per-request tenant context (`src/context.ts`, `src/tenant.ts`):** Resolves `{ orgId, userId, role, tier, database, requestId }` once per `/mcp` request from the verified token, the live D1 `member` table and the `tenants` table, plus reusable helpers (`tenantKey`, `tenantObjectName`, `TenantEnvelope`) for Steps 8–21.
- **Opaque tenant router (`src/router.ts`):** Sends shared-tier companies to `env.HYPERDRIVE` and dedicated ones to the binding named in their `tenants` row, inside `forTenant(ctx, env, ...)`, with transaction-local `set_config('app.tenant_id', $1, true)`. The tier is cached in KV under `org:<orgId>:placement` for a minute; no tool knows which tier it is on.
- **Company settings & lifecycle tools (`src/server.ts`, `src/settings.ts`, `src/members.ts`, `src/pages.ts`):** Added `list_my_companies`, `get_company_settings`, admin-only `update_company_settings` (Neon + forced RLS + KV cache under `org:<orgId>:settings`), admin-only `invite_member` and `remove_member` (through Better Auth's adapter), and an `/accept-invitation` page that only takes a signed-in, verified email matching the invitation. `list_orders` flags large orders from each company's own threshold.
- **Cross-tenant test suite (`test/tenancy/cross-tenant.test.ts`):** Verified shared vs. dedicated routing, guessed customer and order IDs, resource URIs, KV isolation, a query with no `WHERE` clause, tool arguments naming another company, an unauthorized company switch and a forged token, invite hijack, member role rejection (`403`), and instant demotion & removal revocation (`403`). Two planted bugs (a router that ignores the tier, a role trusted from the token) each failed it.

## Verification

- `npm run typecheck` (`cf workers types && tsc`): passed with 0 errors.
- `npm test` (`vitest run` in the Workers runtime): 113/113 tests passed, including 16 in `test/tenancy/cross-tenant.test.ts` and 5 in `test/tenancy/helpers.test.ts`.
- Deployed to Cloudflare Workers: `https://learn-mcp-step-07.httpshussnainkhanworkersdev.workers.dev/mcp`.
- Tested in **Claude** (`claude.png`, company A on the shared tier through `HYPERDRIVE`) and **ChatGPT** (`chatgpt.png`, company B `smciVSxtpjFcFkQrj3tCIaOlpEat9LhD` on the dedicated tier through `HYPERDRIVE_ENTERPRISE`). B, invited into A's company as a member, picked each company on reconnect, was refused the currency change and an order for a customer A doesn't have, and changed its own settings as admin in its own company.

## In My Words

Stockroom now serves many companies from one server, and the big retailer gets its own database. Each person works in one company at a time, sees only that company's orders and settings, and admins can invite or remove teammates and change their company's rules.

## Reflection

- **What I learned:** How one MCP server can serve many companies: the company comes from the sign-in token, the role is checked on every call, and a router picks a shared or dedicated database without the tools knowing.
- **What was hard and how I got past it:** Proving one company can never reach another. I wrote a suite that tries every way across, then planted two bugs to make sure the suite actually fails when something breaks.
- **What I will learn next on my own:** Per-company SSO for the enterprise customer, and sending real verification emails so invitations don't need a manual step.
