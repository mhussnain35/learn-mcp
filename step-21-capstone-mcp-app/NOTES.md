Live URL: https://learn-mcp-step-21.hussnainnazir.workers.dev/mcp

# Step 21 Notes: Stockroom Inventory (capstone)

## What I Built

Stockroom Inventory is a remote MCP app for small shops that keep stock and buy from suppliers. A person asks in Claude or ChatGPT what is low, raises a purchase order, and a manager approves it. Everything runs on Cloudflare Workers, with Neon Postgres for business data and D1 for sign-in.

**Core rows:** remote server with 24 tools; sign-in with many companies; every query scoped by company and by forced row-level security; third normal form (suppliers, stock items, append-only movements, purchase orders, lines); five screens (stock table, reorder form, PO card, KPI dashboard, plan card); SECURITY.md with a test per risk; confirmation before approve, cancel, clear, remove and settings; injection tests on supplier terms and PO notes; tests, evals and logs; staging, production and CI; a price below.

**Extras (two chosen, each justified):**
1. **Durable Objects (PO draft).** Need: a buyer builds an order over several chat turns. Why simpler isn't enough: model memory is lost between turns and the database should not hold half-made orders. Cost: Durable Objects are billed on requests and time; a few hundred drafts a month is cents.
2. **Billing with Stripe (test mode).** Need: a shop has to pay for it. Why simpler isn't enough: a manual invoice cannot limit usage by plan. Cost: Stripe charges a fee per payment and the plan counter is one more Durable Object per company.

**Left out, one line each:** resources and prompts (the tools already answer every case), SSO (shops here use email sign-in), search over text (item lists are short, a filter is enough), KV catalog cache (queries are fast; only settings are cached), Queues and Workflows (nothing here runs longer than one request), skills (no multi-step playbook needed).

**Fallbacks:** a client without screens gets the same answer as text. A client without elicitation gets the sealed confirmation token: the first call returns `CONFIRMATION_REQUIRED` and the same call with the token does it.

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    C1[Claude]
    C2[ChatGPT]
  end
  C1 & C2 -->|OAuth token| W[Worker /mcp]
  W --> G{Tool guard}
  G -->|1 plan limit| DO2[CompanyUsage DO]
  G -->|2 confirm token| T[24 tools]
  G -->|3 audit, redact, log| T
  T -->|company and role from token| D1[(D1: sign-in, roles)]
  T --> N[(Neon Postgres via Hyperdrive, forced RLS)]
  T --> DO1[UserState DO: PO draft]
  T --> UI[5 screens: stock, reorder, PO, KPI, plan]
  S[Stripe test mode] -->|signed webhook| W
  W --> N
```

The company and role come only from the verified token and the database. No tool takes a company or user ID.

## Verification

Run on 2026-12-20 in the sandbox: typecheck, architecture check, environment check, offline evals (31 of 31 prompts name a real tool and arguments) and 151 tests, all passed. Tests cover two companies on both tiers, every tool for leaks, stock never going below zero under many parallel scans, PO approve, receive-once and cancel, confirmation tokens, injection text and Stripe attacks.

**Not tested:** the 25 prompts in claude.ai and ChatGPT, a live Stripe payment, load beyond the concurrency tests, and ChatGPT screens beyond what I ran by hand. Fill the table below only from real runs. Each client is run as one scripted session of the 25 prompts (see the single prompt in my chat notes), and I check every row myself.

| Client | Prompts passed (of 25) | Notes |
| --- | --- | --- |
| claude.ai | 24 | Run 2026-12-21 as one session; the client graded itself. #24 marked F: the tool refused to sell 3 drills because the Desktop run had already taken drill stock to 0. The refusal is the right behaviour, so I left it as a failure and did not re-run. |
| Claude Desktop | 25 | Run 2026-12-21 as one session; the client graded itself and guessed which screens opened. Two findings below. |
| ChatGPT | 23 | Run 2026-12-21 as one session; the client graded itself. F on #4 (no out-only filter, it used the low filter) and #9 (it listed all suppliers, not the one for packing tape). It also marked "screen shown: yes" for tools with no screen, so that column is not reliable. |

**Findings from the Claude Desktop and claude.ai runs (not failures, but real):** a supplier's "minimum order PKR 20,000" is only text in their terms, so a 14,000 order was raised without a warning; and a draft saved as a purchase order gets an ID like `PO-2026-D12F0D776A0`, because it is built from the draft ID so a retry cannot make a second order. There is no "out of stock only" filter, so all three clients used the low filter for that prompt, and ChatGPT marked it a fail.

## Setup steps (new client)

1. Create a Cloudflare account and a Neon project; run `npm run db:migrate:all`.
2. Create two Hyperdrive configs (shared and dedicated) and a KV namespace, put their IDs in `cloudflare.config.ts`.
3. Run `npm run db:seed -- COMPANY_ID` for the client's company, then `npm run deploy:production`.
4. Add the live `/mcp` URL as a connector in Claude and ChatGPT; the first person to sign in becomes the manager.
5. The manager invites staff with `invite_member`.

## Three-minute demo script

1. (0:00) "What is low on stock?" The stock table opens.
2. (0:40) "Reorder it." The reorder form opens; submit it. The PO card shows.
3. (1:20) A large order waits for a manager. As manager: "Approve it." The assistant asks to confirm; confirm.
4. (2:00) "Receive it." Stock goes up once. "How is inventory doing?" The KPI dashboard.
5. (2:30) Show a staff user refused on approve, and company B seeing none of A's items.

## Price

Suggested: **PKR 10,000 per company per month** for Team (about 3 users), plus a one-time setup of PKR 25,000. Reasoning: running cost per shop is small (Workers, Neon and Stripe fees together a few dollars; check current pricing), so the price pays for my support and changes, and sits below the cost of one stock-out or one wrong order. Free plan reads stock but cannot raise purchase orders.

## Sell the work

I read "Sell the work, not the software" and the three pages after it. The first idea I would sell is a finished result, not a login: **a purchase order raised, approved and received, with the stock counted right.** I would sell it first to owners of small shops and distributors in Lahore who order from one to three suppliers and do it today by phone and sheet. The price is per accepted result: about PKR 1,250 for each purchase order that is raised and approved without a phone call, with a monthly minimum of PKR 10,000 that covers the first eight. Only accepted orders count. A manager signing each order is part of the product, and the company isolation test is the proof that one shop's data never reaches another. I would start with one paid pilot shop before building anything more, because the reading says to sell a pilot first and plan margins nearer half than the big numbers people quote. I have not sold this to anyone yet.

## Reflection

- **What worked:** one guard around every tool made isolation, confirmation and plan limits easy to test once.
- **What was hard:** keeping older live steps working on the same shared database, so every change had to be additive.
- **What I would do next:** run the 25 prompts in all three clients on my own, then sell one real setup as a paid pilot.

Practice: 1 B, 2 C, 3 A, 4 D, 5 A, 6 B, 7 C, 8 D, 9 D, 10 A, 11 B, 12 A, 13 D, 14 C, 15 B
