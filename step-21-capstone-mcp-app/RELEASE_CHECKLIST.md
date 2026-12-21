# Release checklist (Stockroom Inventory, step 21)

## Environments

| | Development | Staging | Production |
| --- | --- | --- | --- |
| How | `npm run dev` | `npm run deploy:staging` | `npm run deploy:production` |
| Worker | local | `learn-mcp-step-21-staging` | `learn-mcp-step-21` |
| URL | `localhost:5173` | `https://learn-mcp-step-21-staging.hussnainnazir.workers.dev/mcp` | `https://learn-mcp-step-21.hussnainnazir.workers.dev/mcp` |
| Durable Objects | local | its own (named after the Worker) | its own |
| `BETTER_AUTH_SECRET` | `.dev.vars` | its own, generated once | its own |
| D1, KV, Hyperdrive | local databases from `.dev.vars` | **shared with production** | shared with staging |

**What is and is not separate.** Staging and production have different URLs (so tokens from one are refused by the other), different secrets and Durable Objects. They share the D1, KV and Hyperdrive resources because the Cloudflare account is at its free limit for Hyperdrive configs, so a test company created on staging exists in the shared auth database. Use test companies only on staging. Splitting them fully needs a second Neon branch and Hyperdrive config, which a paid account allows.

A custom domain is not set up: it needs a domain on the Cloudflare account, and changes the OAuth issuer and every connector's URL. See "Later".

## Secrets

- No secret is in a committed file. `scripts/check-architecture.sh` (rule 7) fails a connection string with a password in `src/` or the config.
- First deploy of an environment passes the secret once: `--secrets-file` with a temporary file holding only `BETTER_AUTH_SECRET`, removed straight after.
- Never pass the whole `.dev.vars`.

## Versioning and changelog

1. Every deploy is a Worker version, tagged with the environment and a message (`--message`). Add a line to `CHANGELOG.md`, newest first: date, version ID, what changed, what to watch.
2. Find versions with `npx cf workers versions list --worker learn-mcp-step-21`.

## Before releasing

- [ ] `npm run typecheck`, `npm run check:arch`, `npm run check:env`, `npm test` and `npm run evals` pass.
- [ ] Deployed to staging. [`TEST_PLAN.md`](./TEST_PLAN.md) run in all three clients, every `F` decided.
- [ ] Live eval pass rate is at least 90% (`MIN_EVAL_PASS_RATE=0.90`), or the drop is explained.
- [ ] `CHANGELOG.md` has the entry.

## Rolling out

1. Deploy to production: `npm run deploy:production -- --message "release: short text"`. A person approves it in CI first (the `production` environment).
2. For a gradual rollout, send a share of traffic to the new version first. Use the new version's ID and the current one's:
   `npx cf workers deployments create --worker learn-mcp-step-21 --strategy percentage --versions '[{"version_id":"NEW_ID","percentage":10},{"version_id":"OLD_ID","percentage":90}]'`
   Watch for 10 minutes, then repeat with 100 for the new version.

## Rollback (one step)

Point all traffic back at the last good version. This does not undo database migrations or deleted data, so migrations must be backward compatible for one release.

`npx cf workers deployments create --worker learn-mcp-step-21 --strategy percentage --versions '[{"version_id":"OLD_ID","percentage":100}]'`

If it refuses because a secret changed since that version, say why in the changelog, then add `--bypass-deployment-checks`. Check with `npx cf workers deployments list --worker learn-mcp-step-21`.

## Practice rollback (staging)

1. Deploy staging twice: `npm run deploy:staging -- --message "practice A"`, then again with `"practice B"`.
2. List versions and note the two IDs.
3. Roll staging back to A with the command above, using `--worker learn-mcp-step-21-staging`.
4. Confirm with `deployments list`, then call a tool in a client. Write the IDs in `NOTES.md`.

## Inventory data (step 21)

- [ ] `npm run db:migrate:all` ran `0017_inventory.sql` on staging first. It only adds tables and one column, so the older steps sharing this database keep working.
- [ ] Both sample companies are seeded (`npm run db:seed -- COMPANY_ID`, once for company A and once for B) and each sees only its own items.
- [ ] A purchase order can be raised, approved by a manager, received once, and cancelled, on a Team plan.
- [ ] Stock never shows a negative number after a burst of sales.

## Billing (step 20, carried over)

- [ ] Stripe is in TEST mode (`npm run stripe:setup` refuses a live key). Going live would need a new key, new webhook endpoints, a reviewed privacy policy and terms, and this list repeated.
- [ ] The webhook endpoints exist for production and staging and listen to the three events only.
- [ ] `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` came from `--secrets-file` in `~/learn-mcp-secrets/`, never from the repo.
- [ ] A test-mode purchase changes the plan; hitting a limit shows the upgrade message; `get_my_plan` matches.

## After every release (watch for 30 minutes)

In Observability for the Worker:
- [ ] Errors: the Events chart stays at 0 errors (or near it), and `tool_call` lines with `outcome = error` do not rise.
- [ ] Speed: `durationMs` on `tool_call` and `db.forTenant` spans is no worse than before.
- [ ] Spans: `db.forTenant` still appears after a stock or purchase order call.
- [ ] One call per client still works. If any of these fail, roll back first, then investigate.

## Later

- A custom domain: add the domain to the account, route the Worker, set `BETTER_AUTH_URL` and the token audience to the new URL, and reconnect every client.
- Fully separate staging data: its own Neon branch, Hyperdrive config, D1 and KV.
- Run the live eval in CI on every release with a long-lived, least-privilege test token.
