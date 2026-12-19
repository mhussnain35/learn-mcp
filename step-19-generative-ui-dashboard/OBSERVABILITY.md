# Observability: where to look when something breaks

Every tool call writes one JSON log line, and every database transaction, queue send and workflow start writes a timed span line. Both carry the same `traceId` (the request's `cf-ray`), so one search follows a call from the tool to Neon, the queue and the workflow. Cloudflare's own tracing uses a separate trace ID, so a log line carries both. Cloudflare's own tracing is on too (`cloudflare.config.ts`, `observability`, every request sampled).

## What gets logged

| Line | Fields |
| --- | --- |
| `event: "tool_call"` | `tool`, `orgId`, `userId`, `traceId`, `durationMs`, `outcome` (`ok`, `error` or `threw`), `errorType`, `argKeys` |
| `event: "span"` | `name` (`db.forTenant`, `queue.publish_events`, `workflow.start_sales_report`), `traceId`, `durationMs`, `ok`, `errorType` |

**Never logged:** tool arguments, result text, emails, names, tokens or connection strings. `argKeys` holds the argument *names* only, `errorType` is a code such as `RATE_LIMITED` or a database code such as `57P01`, and free text goes through `redactSecrets` first. `test/observability.test.ts` proves it.

## Where to look

Cloudflare dashboard, Workers & Pages, `learn-mcp-step-19`, **Observability**.

| Question | Where | What to search |
| --- | --- | --- |
| Did the call happen, and how did it end? | Events, Query Builder | `event = tool_call`, then filter by `tool` and `outcome` |
| Which company or user hit it? | Events | `orgId` or `userId` (company and user IDs, never names) |
| Where did the time go? | Events | `event = span` and the same `traceId`: a big `db.forTenant` is the database, a big `queue.publish_events` is the queue |
| Failing more than usual? | Metrics | Requests, errors and CPU time for the Worker; chart `outcome = error` by `tool` |
| One slow call across services | Traces | Open the log line's trace. Our `traceId` is the request's `cf-ray` (shown as `rayId` in `$metadata`). Cloudflare's own trace ID is the different `$metadata.traceId`, so search Traces by that one, or open the trace from the log line |
| Who did what, for the record? | Admin tool `list_audit_logs` | Kept in Neon (step 16), separate from these logs |

## Reading a slow call

1. Find the `tool_call` line and note its `traceId` and `durationMs`.
2. Search `event = span` with that `traceId`.
3. If `db.forTenant` holds almost all the time, look at how the Worker reaches Neon (Hyperdrive pooling, a sleeping branch), not at the query. If it is fast and the call is still slow, the time is in the tool's own work or in the client.

## Known gap

A queue consumer starts a new trace: the `traceId` is not yet carried inside queue messages, so consumer spans do not join the request that sent them. Adding it means extending the message schema, which a later step can do.
