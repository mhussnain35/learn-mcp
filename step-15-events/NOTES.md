Live URL: https://learn-mcp-step-15.hussnainnazir.workers.dev/mcp

## What I Built

- Copied `step-14-tasks/` into `step-15-events/`, updated all identifiers to `learn-mcp-step-15`, and reused the account 2 resources from steps 11 to 14:
  - D1 `learn-mcp-step-11-auth` (`76fbd51e-7c77-4311-b148-4632acc24aa6`)
  - KV `3b1d6d4ec8354a5ab2d691a1ca56f914`
  - Hyperdrive (`--caching-disabled=true`): shared (`ee06c5a2565b49fd97bc7f775c22d535`) and dedicated (`f4cbed950fe84ee68996177241807962`)
  - Queues: `learn-mcp-step-15-order-imports` (+ DLQ) and `learn-mcp-step-15-events` (+ DLQ)
  - Workflow: `learn-mcp-step-15-sales-report`
- Applied Migration `0014_events.sql` (`event_outbox`, `event_subscriptions`, `monthly_threshold_alerts`) with forced RLS (`USING` + `WITH CHECK`) and `REVOKE TRUNCATE`.
- Implemented two domain events in `src/events.ts`:
  - `order.created`: small actionable payload (`orderId`, `orderDate`, `totalPkr`, `customerName`, `suggestedNextTool: "get_sales_summary"`), never full personal data.
  - `sales.threshold_reached`: emitted once per calendar month, by the order that first takes the month's sales to the company's `sales_threshold`, suggesting `generate_sales_report`.
- Implemented the **transactional outbox** in `create_order` and `submit_draft`: the event row is inserted inside the same Postgres transaction as the order and published to `EVENTS_QUEUE` only after the commit, so rolled-back orders never emit events and slow webhooks never block `create_order`. The event ID is built from the order ID, so a retried `submit_draft` makes one event.
- Added the queue consumer: it loads the event in its own company, delivers only to subscribers in the same company, re-checks each is still a member, and ignores an `eventId` the user already received.
- Added `subscribe_events` (poll or webhook, with `webhookProblem` allowing only public `https` host names and delivery with `redirect: "manual"`), `unsubscribe_events`, and the `list_recent_events` fallback tool. Webhook copies are signed with HMAC-SHA256.

## Subscriptions & State Trade-off

- I kept each user's delivered event IDs in their own **`UserState` Durable Object** (`org:<orgId>:user:<userId>`), and the subscriptions and the "threshold already sent" record in company-scoped `event_subscriptions` and `monthly_threshold_alerts` tables in Neon under forced RLS.
- **Trade-off:** A per-user object keeps one writer per user, but `sales.threshold_reached` is for the whole company, so the consumer would have to find every subscribed user's object. One query on a company table finds all subscribers, and one company-wide object would instead hold every member's subscriptions and become a hot spot.

## Client Support Status

- **Claude (claude.ai / Claude Desktop):** Does not yet receive the MCP Events (`io.modelcontextprotocol/events`) extension; `subscribe_events` (poll), `create_order` and the `list_recent_events` fallback work through standard MCP tools.
- **ChatGPT (Custom MCP Server):** The client matrix lists webhook-only Events support; the same poll tools and `list_recent_events` fallback work. I did not test webhook delivery from ChatGPT, only in the tests with a stand-in sender.

## Verification

- `npm run typecheck` passed (`cf workers types && tsc`, 0 errors).
- `npx vitest run` passed: 17 test files, 215/215 tests, including `test/events.test.ts` (webhook URL checks, small payloads, one threshold event a month, rollback sends nothing, signed webhooks to the same company only, duplicate delivery ignored, removed member dropped).
- Deployed to `https://learn-mcp-step-15.hussnainnazir.workers.dev/mcp`.
- Tested in **Claude** (company A, order `SO-2026-C3RKCB`) and **ChatGPT** (company B, order `SO-2026-72ZDSQ`):
  - `claude.png`: `subscribe_events`, `update_company_settings` (threshold PKR 1,000), `create_order`, then `list_recent_events` showing `order.created` (`evt_order_SO-2026-C3RKCB`, PKR 1,220) and `sales.threshold_reached` (`evt_threshold_2026-12`).
  - `chatgpt.png`: the same four steps in ChatGPT, ending with `order.created` (`evt_order_SO-2026-72ZDSQ`) and `sales.threshold_reached` (`evt_threshold_2026-12`). Each company got its own events.

## In My Words

Stockroom now records what happens in the business, such as a new order or a month's sales target being crossed, and can tell the people who subscribed. Each event has a unique ID so repeats are ignored, and apps that can't receive events can ask for the latest ones.

## Reflection

- **What I learned:** How an MCP server can announce business events like new orders and crossed sales thresholds, by writing them with the order and sending them through a queue.
- **What was hard and how I got past it:** Making sure a slow client or a repeated delivery couldn't cause trouble, so I sent events through a queue and gave each one a unique ID so duplicates can be ignored.
- **What I will learn next on my own:** How to retry failed webhook deliveries, and how to receive real push events once Claude and ChatGPT support the Events extension.
