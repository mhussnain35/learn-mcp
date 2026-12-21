# Cross-client test plan

Run this against **staging** before every release, in claude.ai, Claude Desktop and ChatGPT. Turn on only the step 20 connector for the environment under test. Write `P` (pass) or `F` (fail, with what happened) in each box. Use a test company, never a customer's.

Sign in as an admin for the admin rows and as a member for the "403" rows.

## Connect

- [ ] Add the connector by URL, sign in, pick a company, approve consent. claude.ai: `___` Desktop: `___` ChatGPT: `___`
- [ ] The tool list loads and shows 31 tools. claude.ai: `___` Desktop: `___` ChatGPT: `___`
- [ ] A removed member loses access on their next call. `___` `___` `___`

## Read tools

| Tool | Prompt | Expect | claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| `get_sales_summary` | Chart our revenue by month | Sales chart widget | | | |
| `list_orders` | Show the 10 newest orders | Orders table widget | | | |
| `answer_business_question` | Which products earn the most? | Ranked rows | | | |
| `describe_schema` | How is the database organized? | Tables and keys | | | |
| `compare_designs` | Why was the flat spreadsheet a problem? | Findings list | | | |
| `search_sales_policy` | What is our returns policy for damaged goods? | Passages with line numbers | | | |
| `search_sales_policy` | Who won the cricket match? | Abstains, no passages | | | |
| `find_products` | A product for frying | Closest products with scores | | | |
| `get_company_settings` | What is our large-order threshold? | Currency, fiscal month, threshold | | | |
| `list_my_companies` | Which companies am I in? | One company marked current | | | |
| `list_company_members` | Who is in our company? | Names and roles | | | |
| `list_recent_events` | Any new orders lately? | Events or "No events yet" | | | |
| `list_audit_logs` | Who called which tools today? | Tool, user, outcome only | | | |
| `view_draft` | What is in my draft order? | Draft or empty | | | |

## Write tools (test company only)

| Tool | Prompt | Expect | claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| `show_order_form` | Open the order form | Order form widget | | | |
| `create_order` | Order 1 unit of one product for one customer | Order ID and total | | | |
| `add_to_draft` / `view_draft` / `submit_draft` | Build a draft, then save it | Draft, then a saved order | | | |
| `clear_draft` | Throw my draft away | Confirmation asked first | | | |
| `update_company_settings` | Set the threshold to 100000 | Confirmation asked first, then updated | | | |
| `invite_member` | Invite a test address | An accept link | | | |
| `remove_member` | Remove a test member (say no) | `CONFIRMATION_REQUIRED`, nothing removed | | | |
| `add_policy_document` | Add a one-rule test document | Confirmation asked first | | | |
| `update_company_playbook` | Change one sales target | Playbook updated | | | |
| `subscribe_events` / `unsubscribe_events` | Subscribe to new orders, then stop | Subscription saved, then removed | | | |

## Background work

| Tool | Prompt | Expect | claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| `bulk_import_orders` / `get_import_status` | Import two valid rows and one bad row | Status finishes with 2 done, 1 failed and why | | | |
| `generate_sales_report` / `get_report_status` | Run a 2026 report | Task status widget, then a draft | | | |
| `get_sales_kpis` | "How are we doing this quarter?" | KPI card with revenue, change, top customer and product, run-rate | | | |
| `get_sales_kpis` vs `get_sales_summary` | Ask the KPI question, then "chart revenue by month" | Two different screens: KPI card, then sales chart | | | |
| `start_sales_report` / `approve_report` | Start a report, then approve it as an admin | Awaiting approval, then published | | | |

## Widgets

- [ ] Each widget (KPI card, sales chart, orders table, order form, task status) draws, respects light and dark theme, and has no blank frame. `___` `___` `___`
- [ ] The KPI card of a company with no orders shows zeros and "None", never another company's names. `___` `___` `___`
- [ ] The order form creates an order from inside the chat. `___` `___` `___`

## Skills and isolation

- [ ] The `monthly-sales-review` skill and the company playbook are listed and readable. `___` `___` `___`
- [ ] Signed in to company A, no tool ever returns company B's customers. `___` `___` `___`
- [ ] A member calling an admin tool gets a 403-style message, not data. `___` `___` `___`

## Billing (step 20, Stripe test mode)

- [ ] "What plan are we on?" opens the plan card with plan, calls used and the reset date, and no payment form. `___` `___` `___`
- [ ] As an admin: "Upgrade us to Pro" returns a Stripe link that opens in the browser, outside the chat. `___` `___` `___`
- [ ] Pay with Stripe's test card 4242 4242 4242 4242 (any future date, any CVC). Ask for the plan again: it shows Pro after the webhook, not before. `___` `___` `___`
- [ ] On the Free plan, ask for a year-end report: a clear PLAN_LIMIT message with how to upgrade, and no retry. `___` `___` `___`
- [ ] A member who is not an admin asks to upgrade: a 403-style message, no link. `___` `___` `___`

## After the run

- [ ] Staging Observability shows a `tool_call` line for each prompt above, and no line holds an email, token or result text.
- [ ] Anything marked `F` has a note and a decision: fix before release, or ship and write it in `RELEASE_CHECKLIST.md`.
