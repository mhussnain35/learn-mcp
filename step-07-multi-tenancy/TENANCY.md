# Tenancy decision record

**Status:** decided, 11 December 2026 (step 07).
**Context:** Stockroom serves many small distributors on a shared plan, and one large retailer that insists on its own database and its own sign-in. One deployment (`learn-mcp-step-07`) must serve them all, and a single leak between companies ends the business.

## The three ways to keep companies apart

| | Shared schema + RLS (pool) | Schema per company (bridge) | Database or Neon project per company (silo) |
| --- | --- | --- | --- |
| **Isolation** | Every row carries `org_id`; forced RLS and the connector role keep companies apart inside one set of tables. A bug in a policy affects everyone. | Separate tables per company in one database. Better than rows, but one role and one instance still see every schema. | Separate database (or a whole Neon project with its own compute). A query can't reach another company's data at all. |
| **Cost** | Lowest: one database, one Hyperdrive config, one pool. | About the same as a database per company on Neon, with more objects to manage. | One database and one Hyperdrive config per company. Neon projects scale to zero, so an idle one costs almost nothing. |
| **Migrations** | One run. | One run per schema, inside one database. | One run per database; needs a script that loops over every tenant database. |
| **Noisy neighbours** | Everyone shares compute and connections; one heavy company slows the rest. | Same as shared: one instance. | A Neon project has its own compute, so one company's spike stays its own. |
| **Backups and restore** | Restore is all-or-nothing; one company's rows can only be put back by hand. | Same instance, same restore. | Point-in-time restore per company, without touching anyone else. |
| **Compliance** | Hard to promise data residency or deletion for one company. | Slightly easier to delete one company. | Per-company region, retention and deletion; easy to show an auditor. |

Neon's own guide doesn't recommend a schema per company for SaaS: it costs about as much as a database per company and adds risk without the isolation. It recommends a project per tenant when isolation matters, and calls shared tables a reasonable start. Book lesson 19.7 makes the same split: pool by default, silo for those who pay or must comply.

## Decision

- **Shared tier (default):** shared tables in the Neon `step-07` branch, forced row-level security, the `stockroom_app` connector role through the shared Hyperdrive config, and the company set for one transaction with `set_config('app.tenant_id', $1, true)` (as in step 06).
- **Enterprise tier:** the large retailer gets its **own Neon database** with its own `stockroom_app` role and password, behind its **own Hyperdrive config** (query caching off). The same numbered migrations run there, so RLS is on there too: defence in depth even when the database holds one company.
- **No schema-per-company tier.** It adds risk with no gain over the two above.

## How the server applies it

- **Where the company comes from:** only the verified access token (`org_id`, chosen when the user connects). A token speaks for one company for its whole life; to work in another company the user reconnects. No tool, resource or prompt takes a company or user ID as input.
- **Checked on every request:** membership and role are read from the D1 `member` table each time, so a removed member or a demoted admin loses access on the next call, not when the token runs out.
- **Tenant context:** `{ orgId, userId, role, tier, requestId }`, resolved once per request and passed to every handler.
- **Tenant router:** the one place that turns a tenant context into a database connection. The tier comes from a `tenants` table (`org_id`, `tier`, `binding`); tools never know which tier they use.
- **Names:** every KV key, Durable Object name and log field starts with the company (`org:<orgId>:...`), built by `tenantKey()` and `tenantObjectName()`.
- **Background work (later steps):** every queue message, Workflow run, task and event carries a `TenantEnvelope` (`orgId`, `userId`, `requestId`), and the handler re-checks membership before acting.

## Company life

- **Create:** signing up creates a personal company where the user is admin.
- **Invite:** `invite_member` (admin only) writes an invitation through Better Auth's database adapter and returns an accept link. The invitee signs in on `/accept-invitation` and accepts through the organization plugin.
- **Work in another company:** `list_my_companies` lists them; the user disconnects and reconnects the connector and picks one. No tool switches companies.
- **Remove:** `remove_member` (admin only) deletes the membership and cancels open invitations; the member is refused on their next request. Nobody can remove themselves or the last admin.
- **Close:** not a tool yet. Closing a company means removing its members, deleting its rows (and its database, if dedicated) and its `org:<orgId>:` KV keys; that is a destructive admin action that needs the confirmation pattern from step 16.

## Known limits

- **Invitations need a verified email, and the server sends no email.** The organization plugin accepts an invitation only for a signed-in user whose email matches it *and* is verified (`requireEmailVerificationOnInvitation`). Without verification, anyone could sign up first with the invitee's address and take the invitation. Until the server can send verification email, an address is verified only by an operator (`UPDATE "user" SET "emailVerified" = 1 ...` in D1) or, later, by a company's own SSO.
- **Tier changes take up to a minute.** Each company's tier is cached in KV for 60 seconds (KV's shortest expiry). `npm run tenant:set-tier` moves no data: seed or copy the company into its new database first.
- **Settings may be up to an hour stale across locations.** They are cached in KV for an hour and deleted on every update, but KV is eventually consistent, so another location can serve the old value briefly.
- **No per-company SSO yet** (optional in this step).

## Cross-tenant test results

`npm test` runs `test/tenancy/` with two companies: A on the shared tier and B on the dedicated tier, each with a marker customer only it has, plus M, a member invited into A.

| Attempt | Result |
| --- | --- |
| B's rows in the shared database, or A's in the dedicated one | None: each company's data is only in its own tier's database |
| A or B lists or orders for the other's customer ID | Refused: 0 matching orders, and the same "not found" as for an ID that doesn't exist |
| A guesses B's order ID as a filter | 0 matching orders |
| Every read tool as A, looking for B's data or ID | Nothing of B's in any result |
| Resource and prompt URIs | The server offers none; reading a made-up URI for B fails |
| KV keys | Every key starts with `org:<orgId>:`; A's settings change doesn't touch B's; `tenantKey` refuses parts that could fake a separator |
| A query with no `WHERE` clause, as the connector with A set, on both databases | Row-level security returns only A's rows |
| A tool argument naming another company (`org_id`, `orgId`) | Ignored: A gets its own data |
| A switches its session to B, or forges `org_id` in its token | Refused (Better Auth refuses the switch; the token's signature fails) |
| A member calls admin tools | 403-style error |
| An admin demoted mid-session | Admin tools refused on the next call |
| A removed member, same token | 403 on the next call |
| Someone else, or M before verifying, accepts M's invitation | Refused |

**Planted bugs, to prove the suite can fail:** a router that ignores the tier (everyone on the shared database) failed the two-tier test; trusting the role in the token instead of re-reading membership failed the member, demotion and removal tests. Both were removed.
