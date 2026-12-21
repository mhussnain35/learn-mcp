# Security: Stockroom MCP server (step 16)

This is the threat model for `learn-mcp-step-20`, each risk with its fix and the test that proves it.
Run all of them with `npx vitest run`. New tests are in `test/security.test.ts`; the others were written in earlier steps and still pass.

## What we protect

- **Company data**: orders, customers, products, policies, playbooks, settings, reports and events, in Neon (shared or dedicated) and D1.
- **People's access**: sign-in, access tokens, company membership and roles (D1).
- **The company's trust in what the model does**: a read must never turn into a write because of text the model saw.
- **Secrets**: `BETTER_AUTH_SECRET`, connector role passwords, the Workers AI token.

## Who might attack, and where they get in

| Attacker | Entry points |
| --- | --- |
| Someone with no account | `/mcp` with no token, a forged token, discovery and sign-in pages |
| A signed-in user in another company | Guessed IDs (orders, runs, tasks, imports, events), shared caches, queue and Workflow messages |
| A member trying to do an admin's job | Admin tools, approving a report, removing a member |
| An outsider who can write text the model will read | A customer or product name in a CSV import, a policy document, an event payload, a display name |
| A user who was removed or demoted | Queued imports, running Workflows, tasks and event deliveries that outlive their access |
| A subscriber with a webhook URL | Server-side requests to internal addresses |

## Risks, fixes and the test that proves each

| # | Risk | Fix | Test |
| --- | --- | --- | --- |
| R1 | A token signed by someone else, unsigned, expired, or meant for another server is accepted | Better Auth verifies signature, issuer, expiry and that the audience is this server's `/mcp` resource (`requireMcpAuth`). No token is ever passed on to another service: Neon, D1 and Workers AI are called with the Worker's own credentials. | `security.test.ts` R1 (forged, unsigned, expired); `auth.test.ts` (forged token, audience in claims) |
| R2 | A destructive tool runs because a model was tricked, or replays an old approval | `add_policy_document`, `clear_draft`, `remove_member`, `update_company_playbook` and `update_company_settings` return `CONFIRMATION_REQUIRED` and a sealed token first. The token is HMAC-signed (`createRequestStateCodec`), expires in 5 minutes, and is bound to the company, user, tool and a hash of the exact arguments. A changed, expired, tampered or foreign token is refused. | `security.test.ts` R2 (first call changes nothing, same call confirms, changed argument, other tool, tampered, junk, other company, other user, expired, wrong key, every destructive tool asks) |
| R3 | Text an outsider wrote (a customer name) tells the model to act | Tools that return company text start with a notice that it is data. Event names are cleaned and capped (`cleanName`). The server never lets the model reach a destructive action without the confirmation in R2, so even an obeyed instruction only produces a question for the user. | `security.test.ts` R3 (injected customer name: marked as data, no write, no member removed, destructive tool still asks); `events.test.ts` (clean names) |
| R4 | Oversized, out-of-range or malformed input | Every tool has a strict Zod schema (lengths, ranges, enums, formats, ID patterns). SQL is parameterised and each tool uses a fixed query. | `security.test.ts` R4; `orders.test.ts` (unknown customer, product, repeated product) |
| R5 | A secret reaches a log, an error or a tool result | Errors go through `redactSecrets` (connection strings, bearer tokens, JWTs, `secret=`/`token=` values, long hex keys). The audit log holds no arguments or text. Secrets live in Wrangler secrets and git-ignored `.dev.vars`; the confirmation key is derived from `BETTER_AUTH_SECRET`, never the secret itself. | `security.test.ts` R5 (redaction, audit columns) |
| R6 | Nobody can tell who did what | `audit_log` records the user, tool, time and outcome of every tool call (`ok`, `error`, `confirmation_required`, `confirmation_refused`). The connector role can insert and read, never update or delete. Admins read it with `list_audit_logs`. | `security.test.ts` R6 (per-company, append-only) |
| R7 | Abuse or a runaway client | Write tools are limited to 20 calls per user per minute in each user's Durable Object (`RATE_LIMITED`). Webhook delivery times out after 5 seconds. | `userstate.test.ts` (rate limit) |
| R8 | One company reaches another's data | The company comes only from the verified token. Every query filters on `org_id` and forced row-level security filters again. Run, task, import and event IDs are looked up inside the caller's company, so a foreign ID gets the same "not found" as a missing one. KV and Durable Object names are built with `tenantKey`/`tenantObjectName`. | `tenancy/cross-tenant.test.ts`, `rls.test.ts`, `tasks.test.ts` (tenant isolation), `events.test.ts` (company only), `security.test.ts` R2/R6 |
| R9 | Stale authority: a removed or demoted user's background work still runs | Queue consumers, Workflow steps, tasks and event deliveries re-check the person's membership and role right before each consequential action (`currentRole`). A removed subscriber's subscription is dropped. | `salesreport.test.ts` (starter left, approver no longer admin, approver demoted), `tasks.test.ts` (user removed while waiting), `imports.test.ts` (user removed), `events.test.ts` (removed member) |
| R10 | A webhook URL is used to reach internal hosts | Only public `https` host names, no IP addresses, ports or logins. Checked when saved and again when sending. Redirects are never followed. Each copy is signed (HMAC-SHA256). | `events.test.ts` (webhook URLs, signature) |
| R11 | A page or widget runs text it didn't write | Widgets are React and render text as text. They hold no secrets and call only this server's own tools, which apply R1 to R9 again. | `widgets.test.ts` |
| R12 | Someone upgrades a company they don't own, or a forged Stripe event upgrades the wrong one | `upgrade_plan` is admin-only and makes the Checkout session on the server; the session ID is stored against the signed-in company in `billing_refs`. The webhook checks Stripe's signature on the raw body (HMAC-SHA256, 5-minute window), then finds the company through ONE narrow lookup (`company_for_stripe_ref`, one Stripe ID in, one company ID out) and sets that company with the step-6 helper before changing anything. Metadata and `client_reference_id` are never read. | `billing.test.ts` (non-admin refused, signature checks, metadata naming B changes only A, unknown session ignored); `rls.test.ts` (the one definer function) |
| R13 | A replayed or reordered Stripe event | Each event ID is stored in `stripe_events` in the same transaction as the plan change, so a repeat does nothing. The plan row keeps the `created` time of the newest event applied and ignores an older one. | `billing.test.ts` (same event twice, older event after newer) |
| R14 | A company runs past its plan, or keeps using work it stopped paying for | Every tool call is counted in the company's own Durable Object (`org:<orgId>`) before anything else; one call is handled at a time, so 20 at once can't pass the limit. A report or import checks the plan again from Neon at run time. | `billing.test.ts` (20 concurrent calls, limit message, cancellation while an import is queued) |
| R15 | A card number or Stripe key reaches the chat, a widget or a log | Payment happens on Stripe's own page, reached by a link that opens outside the chat. The widget only asks the host to open that link. The Stripe keys are read in `billing.ts` only (architecture rule 4c) and are deployed with `--secrets-file` from a file outside the repo. Stripe error text is never returned or logged, only its type. | `billing.test.ts` (get_my_plan data holds no URL); `check:arch` rule 4c |

## Known limits

- **Elicitation:** the server asks for confirmation with the two-call token flow, which works in every client. It does not yet return the in-protocol `input_required` elicitation form. Neither Claude nor ChatGPT is sent one by this server today. Step 20 follows the same line: an upgrade is a plain Stripe link that `upgrade_plan` returns, and a year-long report already asks for the starter's yes through the report workflow, not a form-mode elicitation.
- **Audit log scope:** it records outcomes, not arguments. That is deliberate (R5), but it can't answer "what exactly was changed". Business tables keep their own history.
- **Rotation:** rotating `BETTER_AUTH_SECRET` signs everyone out and voids pending confirmations. Connector role passwords are rotated with `npm run db:connector`, then the Hyperdrive config is updated.
