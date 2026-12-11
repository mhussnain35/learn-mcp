Live MCP URL: https://learn-mcp-step-06.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 06: Production Data Tools on Neon (Hyperdrive, Writes, and Forced RLS) — Notes

## Setup, Migrate, Hyperdrive, and Deploy

1. In Neon Console, branch `step-06` from `step-05` (set to **Never expire**), put its owner connection string (pooling off) in `.dev.vars` as `DATABASE_URL`, and apply migrations `0005_connector_role.sql` and `0006_row_level_security.sql`:
   ```bash
   nvm use 24 && cd step-06-neon-production
   npm install
   npm run db:migrate
   ```
2. Give `stockroom_app` a password without typing it anywhere. The script sets it on `step-06`, checks `rolsuper` and `rolbypassrls` are false, saves it in `.dev.vars` and fills the git-ignored `hyperdrive.json`. Then branch `step-06-dev` from `step-06`, add its owner string as `DEV_DATABASE_URL`, and run the script again to write `LOCAL_HYPERDRIVE_URL` for `npm run dev`:
   ```bash
   npm run db:connector
   ```
3. Create Step 06's own D1 database and Hyperdrive config (with **query caching OFF** so cached results can never cross tenants):
   ```bash
   npx cf d1 create --name learn-mcp-step-06-auth
   npx cf d1 migrations apply 8f8184a2-79a1-48a4-b528-3ebe3971d646 --dir migrations --local
   npx cf d1 migrations apply 8f8184a2-79a1-48a4-b528-3ebe3971d646 --dir migrations
   npx cf hyperdrive create --body "$(cat hyperdrive.json)" && rm hyperdrive.json
   ```
4. Run the tests, deploy with the auth secret in a temporary file, sign in from Claude, then seed the demo sales into my new company:
   ```bash
   npm test             # 92 tests on a throwaway local Postgres
   umask 077
   printf 'BETTER_AUTH_SECRET=%s\n' "$(openssl rand -base64 32)" > /tmp/step06.secrets
   npx cf deploy --secrets-file /tmp/step06.secrets && rm /tmp/step06.secrets
   npm run db:seed -- g4tdUXiRZGZGk8Q383tvTrd2X7GkOjud
   ```
   The Worker reaches Neon only through Hyperdrive as `stockroom_app`; it holds no connection string. Neon's `pg_stat_activity` shows the pooled `stockroom_app` connections Hyperdrive keeps open after my tool calls.

## Defense-in-Depth Security & Planted-Bug Checks
- **Why Hyperdrive query caching MUST be off:** Hyperdrive caches by SQL text and parameters without knowing the transaction-local `app.tenant_id` setting; enabling caching could hand Company A's cached rows to Company B.
- **Why `forTenant` uses `set_config('app.tenant_id', $1, true)` inside a transaction:** `true` scopes `app.tenant_id` to the current transaction, so when Hyperdrive returns the connection to its pool, the next company never inherits the previous tenant ID.
- **Why the connector role is made in SQL:** a role made in the Neon console joins `neon_superuser` and gets `BYPASSRLS`. `stockroom_app` is `NOBYPASSRLS`, owns nothing, and can only read and write the five business tables.
- **Which check catches which bug:**
  - **Data matrix (`test/rls.test.ts`)** catches (1) a policy with `WITH CHECK (true)` (company A could write an order for company B) and (2) a query run outside `forTenant` (it sees 0 of A's 167 orders, because RLS fails closed when `app.tenant_id` is null).
  - **Query check (`test/rls.test.ts`)** catches (3) a query missing its `WHERE org_id = $1` filter. It runs each tool's query as a superuser (no RLS) and as the connector, and the results must match. The data matrix alone can't catch it, because forced RLS still hides other companies' rows.
- **Additional Lesson 19.10 gaps closed:** identical `"not found"` errors on `create_order` whether a customer/product is missing or belongs to another company; `REVOKE TRUNCATE` on both roles; no `SECURITY DEFINER` functions or owner-rights views; only Postgres error codes in logs and errors, never row data.

## Test Prompts (Claude & ChatGPT)
1. *"List our 5 most recent orders, then show me the next page."*
2. *"Give me sales by month for 2026, then our top 5 products by revenue."*
3. *"Create an order for Karachi Foods: 5 Green Tea 30 Bags and 2 Cooking Oil 5L. Then list today's orders to confirm it was saved."*

## In My Words
Stockroom's staff can now page through their orders, see sales totals by month, product or customer, and record a new order just by asking Claude or ChatGPT. Each company only ever sees and changes its own rows, and the database itself enforces that, so one buggy query can't show one customer another's orders.

## Reflection
- **What I learned:** How to make data tools production-ready: Hyperdrive pooling, a least-privilege connector role, cursor paging, and an order with its lines saved in one transaction.
- **What was hard and how I got past it:** Proving the data really stays apart. Planting three bugs showed me the data matrix catches two of them and only the query check catches a missing `org_id` filter.
- **What I will learn next on my own:** Multi-tenancy beyond row-level security: when a big client should get its own dedicated database, and how one server routes each company to the right one.
