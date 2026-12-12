Live URL: https://learn-mcp-step-10.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 10 Notes — Skills over MCP

## What I Built

- **Per-company playbooks migration (`db/migrations/0010_company_playbooks.sql`):** Added `company_playbooks` (`org_id` primary key, `sales_targets`, `product_terms`, `sign_off_steps`, `updated_at`, `updated_by`) to both the shared (`step-10`) and the dedicated enterprise (`step-10`) Neon branches, with forced Row-Level Security (`USING` + `WITH CHECK`), `TRUNCATE` revoked, and `SELECT, INSERT, UPDATE` only for `stockroom_app`. Length limits are also `CHECK` constraints in the table.
- **Versioned shared skill (`skills/monthly-sales-review/SKILL.md`):** Guides the model to read `company-playbook` first, pull exact totals with `get_sales_summary` (sales chart), check orders with `list_orders` (orders table), compare against the playbook target, and write a summary under 200 words with two or three recommendations. It holds no company-specific data.
- **Per-company dynamic skill & SDK v2 extension (`src/playbook.ts`, `src/skills.ts`):** Attached `@modelcontextprotocol/server/ext/skills` (`SkillsExtension`, `io.modelcontextprotocol/skills`, `skill://stockroom/`) to serve the shared skill and each caller's own `company-playbook`, built from Neon through `forTenant` (the company comes from the token, never from tool input).
  - Returned with `cacheScope: "private"` and `ttlMs: 0`, so no shared cache can pass one company's playbook to another.
  - Admin-written fields are shown as quoted reference data (`> ...`, triple backticks neutralized) under clear headings, never as instructions.
  - Built with `skillEntry(...)`, so the SHA-256 digest changes whenever an admin edits the playbook and clients must approve the new content.
- **Admin-only `update_company_playbook` tool (`src/server.ts`):** Needs `tenant.role === "admin"` (members get `403 Forbidden`) and Zod limits of `salesTargets` ≤ 400, `productTerms` ≤ 500, `signOffSteps` ≤ 500 characters. It changes only the fields given.

## Client Support Status (`io.modelcontextprotocol/skills`)

- **Claude:** FILL IN (did your Claude app list or approve the two skills? Say so in one line, or say it only used the tools). In my test the review followed the skill's steps: it read the playbook first, used the chart and orders table, named the PKR 3,500,000 target and the regional manager sign-off, and stayed under 200 words.
- **ChatGPT:** Used the tools but did not follow the skill. `update_company_playbook` and `get_sales_summary` worked and it answered with company B's own numbers, but its review had no top product, no top customer and no recommendations, so it never loaded `monthly-sales-review`.

## Verification

- `npm run typecheck`: passed with 0 errors.
- `npm test`: **151 / 151** tests passed in 12 files, including `test/skills.test.ts` (8 tests: skills list, shared skill identical for everyone, each company reads only its own playbook through `skills/list`, `skills/get` and `resources/read`, private cache scope, quoted data with no backtick fences, digest changes after an edit, length limits and partial updates), the member `403` check on `update_company_playbook` in `test/tenancy/cross-tenant.test.ts`, and the new migration and table in `test/migrations.test.ts` and `test/rls.test.ts`.
- Applied `0010_company_playbooks.sql` to both Neon branches with `npm run db:migrate:all` (1 applied each).
- Deployed to Cloudflare Workers: `https://learn-mcp-step-10.httpshussnainkhanworkersdev.workers.dev/mcp`.
- Tested in **Claude** (`claude.png`): admin saved the playbook (PKR 3,500,000 for Q1, 30-day payment, 14-day returns, discounts above 10% need the regional sales manager) on the shared tier, then ran a review for November 2026: revenue PKR 327,800 from 14 orders and 224 units, up about 183% on October, top product Sella Rice 10kg (38%), top customer Quetta General Store.
- Tested in **ChatGPT** (`chatgpt.png`): admin saved company B's playbook (PKR 1,200,000 for Q1, 45-day payment, finance head approves orders over PKR 500,000) on the dedicated enterprise tier, and later answers used only B's numbers, none of A's.

## In My Words

Stockroom now teaches the assistant how each company likes to sell. There is one shared guide for monthly reviews, and each company gets its own playbook of targets, terms and sign-off steps. Admins can change it, members cannot, and each business only ever sees its own.

## Reflection

- **What I learned:** An MCP server can share skills as well as tools. One common review guide serves everyone, while a second skill is built per company from its own settings.
- **What was hard and how I got past it:** FILL IN (in your own words: what slowed you down in step 10, for example the new Neon branches, the Hyperdrive ids, or the `cf d1` command that did not exist, and how you fixed it).
- **What I will learn next on my own:** How different AI apps load and approve server skills, and what happens to the approval when a playbook changes.
