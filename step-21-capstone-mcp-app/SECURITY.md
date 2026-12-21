# Security: Stockroom Inventory MCP server (step 21)

Threat model for `learn-mcp-step-21`. Each risk has its fix and the test that proves it. Run them all with `npx vitest run`.

## What we protect

- **Company data**: suppliers, stock items, stock movements, purchase orders, settings, audit log, in Neon (shared or dedicated tier) and D1 (sign-in).
- **People's access**: sign-in, access tokens, company membership and roles (manager or staff).
- **Trust in what the model does**: a read must never turn into a write because of text the model saw.
- **Secrets**: `BETTER_AUTH_SECRET`, connector role passwords, Stripe keys (test mode only).

## Who might attack, and where they get in

| Attacker | Entry points |
| --- | --- |
| Someone with no account | `/mcp` with no token, a forged token, the sign-in pages, the Stripe webhook URL |
| A signed-in user in another company | Guessed IDs (items, suppliers, purchase orders), shared caches, Durable Object names |
| Staff trying a manager's job | `approve_purchase_order`, `cancel_purchase_order`, settings, invites, removing people |
| An outsider who can write text the model will read | A supplier's terms, an item note, a purchase order note, a display name |
| A user removed or demoted | A token that is still valid, a draft left in their Durable Object |

## Risks, fixes and the test that proves each

| # | Risk | Fix | Test |
| --- | --- | --- | --- |
| R1 | A token signed by someone else, unsigned, expired, or meant for another server is accepted | Better Auth checks signature, issuer, expiry and that the audience is this server's `/mcp`. No token is passed on to another service. | `security.test.ts` R1, `auth.test.ts` |
| R2 | A destructive tool runs because the model was tricked, or an old approval is replayed | `approve_purchase_order`, `cancel_purchase_order`, `clear_po_draft`, `remove_member` and `update_company_settings` return `CONFIRMATION_REQUIRED` and a sealed token first. The token is HMAC-signed, expires in 5 minutes, and is bound to the company, user, tool and a hash of the exact arguments. | `security.test.ts` R2 (first call changes nothing, same call confirms, changed argument, other tool, tampered, other company or user, expired, wrong key, every destructive tool asks); `inventory.test.ts` (approve asks first) |
| R3 | Text an outsider wrote (supplier terms, a PO note) tells the model to act | Tools that return company text start with a notice that it is data. Notes are stripped of control characters and capped at 300 characters. Even if the model obeys, a destructive tool only produces a question for the user (R2). | `security.test.ts` R3 (injected supplier terms and PO note: marked as data, no write, no approval, no member removed; control characters stripped) |
| R4 | Oversized, out-of-range or malformed input | Strict Zod schemas on every tool (lengths, ranges, enums, ID patterns). SQL is parameterised. A stock change must be a non-zero whole number with a reason that fits its sign. | `security.test.ts` R4 |
| R5 | A secret reaches a log, an error or a result | Errors go through `redactSecrets`. Logs hold argument names, never values. The audit log holds no arguments or text. | `security.test.ts` R5, `observability.test.ts` |
| R6 | Nobody can tell who did what | `audit_log` records user, tool, time and outcome for every call. The connector role can insert and read, never update or delete. Managers read it with `list_audit_logs`. | `security.test.ts` R6 |
| R7 | Abuse or a runaway client | Write tools are limited to 20 calls per user per minute in the user's Durable Object (`RATE_LIMITED`). | `userstate.test.ts` |
| R8 | One company reaches another's data | The company comes only from the verified token. Every query filters on `org_id` and forced row-level security filters again. IDs are looked up inside the caller's company, so a foreign ID gets the same "not found" as a missing one. KV keys and Durable Object names are built by `tenantKey` and `tenantObjectName`. | `tenancy/cross-tenant.test.ts`, `rls.test.ts` (tables, policies, every tool, every query with its WHERE removed) |
| R9 | Staff do manager work, or a demoted manager keeps the power | Approve, cancel, settings, invites and removals check the role from the database on every call. Staff get a `403 Forbidden` that says to ask a manager. A demotion applies on the very next call. | `tenancy/cross-tenant.test.ts` (staff refused, demoted admin, removed member) |
| R10 | Stock goes negative, or history is rewritten | Stock is the sum of append-only `stock_movements`. A change locks the item row and refuses to go below zero. The connector role has no UPDATE or DELETE on movements or PO lines. | `inventory.test.ts` (below zero refused, many scans at once), `rls.test.ts` (no UPDATE or DELETE) |
| R11 | A purchase order is received twice, or approved without a manager | Receiving moves the order out of "approved" in the same transaction that adds stock. A large order stays `pending_approval` until a manager confirms. | `inventory.test.ts` |
| R12 | A forged or replayed Stripe event changes a plan | Stripe's signature is checked on the raw body. The company is found through one narrow lookup of a session the server recorded; metadata is never read. Each event is stored once. | `billing.test.ts`, `rls.test.ts` (one definer function) |
| R13 | A company runs past its plan | Each call is counted in the company's own Durable Object before anything else. Free cannot raise purchase orders. Cancellation applies on the next call. | `billing.test.ts` |
| R14 | A card number or Stripe key reaches the chat or a log | Payment happens on Stripe's own page. Keys are read in `billing.ts` only (architecture rule 4c) and deployed from a file outside the repo. | `check:arch` rule 4c |

## Known limits

- **Confirmation is a sealed two-call token, not MCP elicitation.** The first call returns `CONFIRMATION_REQUIRED` and a token; the same call with the token does the action. It works in every client, including ones that do not support elicitation. It does not show an in-protocol form. The model sees the question in the tool result and asks the person.
- **Audit log records outcomes, not arguments.** Deliberate (R5), but it cannot say what exactly changed. Business tables keep their own history; stock movements are never edited.
- **Rotation:** rotating `BETTER_AUTH_SECRET` signs everyone out and voids pending confirmations.
- **Not tested:** a real Stripe live payment (test mode only), load beyond the 20-at-once concurrency tests, and any attack through the clients' own apps.
