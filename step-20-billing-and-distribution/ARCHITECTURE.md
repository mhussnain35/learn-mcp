# Architecture: the boundaries of learn-mcp-step-20

Coding agents write most of the changes to this server, and nobody can read every line. So the shape of the server is written down here, and `scripts/check-architecture.sh` fails any change that crosses a boundary. CI runs it on every push (`.github/workflows/step-20-ci.yml`), and you can run it yourself with `npm run check:arch`.

**These rules are mine.** An agent may propose a change to a rule. A rule and the code it governs are never changed in the same commit: change the rule first, review it on its own, then change the code.

## How the code is laid out

| Folder | What lives there | May import |
| --- | --- | --- |
| `src/` | The Worker: tools, resources, auth, queues, workflows | itself, `skills/` text files, npm packages |
| `widgets/` | React widgets, bundled into `ui://` resources | itself, npm packages. Never `src/` |
| `test/`, `evals/`, `scripts/` | Tests, evals and tooling | anything in `src/` |
| `db/`, `migrations/` | SQL and the scripts that apply it | nothing from `src/` |

## The rules

| # | Rule | Why | Allowed in |
| --- | --- | --- | --- |
| 1 | Only the tenant router opens a transaction or sets the company (`BEGIN`, `COMMIT`, `ROLLBACK`, `set_config`, `app.tenant_id`). | One place decides whose rows a query can see. A second place is a second chance to forget. | `src/router.ts` |
| 2 | Only the router imports the database driver as a value. `import type` from `pg` is fine anywhere. | Tools get a `tx` from `forTenant` and cannot open a connection of their own. | `src/router.ts` |
| 3a | Only the tenant module spells an `org:` KV key or Durable Object name. | Two companies can never build the same key. | `src/tenant.ts` |
| 3b | Only the user-state client names a Durable Object. | The name comes from the verified company and user, never from tool input. | `src/user-state-client.ts` |
| 3c | Only the settings module and the router use the KV cache. | Cached data is per company and can be a minute stale, so few places may touch it. | `src/settings.ts`, `src/router.ts` |
| 4a | Only `auth.ts` and `server.ts` read `BETTER_AUTH_SECRET`. | `auth.ts` signs sessions. `server.ts` seals confirmation tokens. Nothing else needs it, and nothing may log it. | `src/auth.ts`, `src/server.ts` |
| 4c | Only `billing.ts` reads `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`. | One file talks to Stripe and checks its signature, so a Stripe key can't leak through a tool, a log line or a widget. | `src/billing.ts` |
| 4b | No `process.env` in the Worker. | A Worker gets its settings through bindings. | nowhere |
| 5 | No tool input has an `orgId` or `userId` field. | The company and user come from the verified token. A model must never be able to choose them. | nowhere in `src/server.ts` |
| 6a | Widgets never import from `src/`. | Widgets run in the client's iframe, not in the Worker. | nowhere |
| 6b | `src/` never imports `test/`, `scripts/`, `evals/` or `widgets/`. | Production code must not depend on tooling. | nowhere |
| 7 | No connection string with a password in `src/` or `cloudflare.config.ts`. | Secrets reach the Worker through bindings and `--secrets-file`, never through a file that gets committed. | nowhere |

## Dashboard boundary (step 19)

The dashboard is a library of five widgets (`widgets/`: KPI card, sales chart, orders table, order form, task status) that share `widgets/common.tsx`, `widgets/parts.tsx` and one stylesheet. A widget only draws what its tool returned; it holds no company data and makes no calls of its own except the ones the order form already made. The model picks the screen from the tool and resource descriptions, so each one says when to use it. `get_sales_kpis` takes a period **name**, never dates or a company, and every query behind it is scoped by the caller's `org_id`. `npm run eval:dashboard` fails if a prompt, a tool, a widget and the skill's intent map disagree.

## Observability boundary

`src/observability.ts` is the only place that writes tool-call logs and spans. It logs IDs, tool names, argument **names** (never values), timings and error types. It never logs tool arguments, result text, emails or names. Free-form text goes through `redactSecrets` first. `test/observability.test.ts` proves this.

## What the check cannot catch

It searches text. It misses a key built from pieces at run time, a dynamic `import()` of another driver name, and any rule that needs meaning to judge (for example "tools never branch on the tier"). Those stay with code review and with the isolation tests in `test/rls.test.ts` and `test/tenancy/`.

## Changing a rule

1. Open a change that edits only this file and `scripts/check-architecture.sh`.
2. Review it on its own and say why the boundary moves.
3. Only then change the code that needed the new boundary.
