Live MCP URL: https://learn-mcp-step-03.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 03: Resources and Prompts — Notes

## Setup, Run, Test, and Deploy

1. Create Step 03's own KV namespace and bind it as `NOTES` in `cloudflare.config.ts`:
   ```bash
   nvm use 24
   cd step-03-resources-and-prompts
   npx cf kv namespaces create --title learn-mcp-step-03-notes
   ```
   Bound in `cloudflare.config.ts` with ID `7f1b52f94b2a4cf297aedec5a26b72f9`.

2. Typecheck, test, run locally, and deploy:
   ```bash
   npm run typecheck
   npm test
   npm run dev       # http://localhost:8787/mcp
   npm run deploy    # deploys learn-mcp-step-03
   ```

## MCP Primitives Breakdown (Tool vs. Resource vs. Prompt)

| Feature | Primitive | Controlled By | Why |
| --- | --- | --- | --- |
| `list_notes`, `get_note`, `create_note`, `delete_note` | Tool | Model | Model decides when to search, read, save, or delete notes during conversation (also keeps a portable path on clients that don't surface resources/prompts yet). |
| `note://{id}` (`note`) | Resource + Template | Host app / User | Read-only account notes at stable URIs that reps can attach as chat context (`resources/list`, `resources/read`). |
| `summarize_notes` | Prompt | User | Ready-made weekly summary template with an optional `tag` argument, triggered directly by the user. |

### Why Prompts Are Rarely Used Today (vs. Skills in Step 10)
- **Prompts** are user-triggered slash templates: the person must remember the prompt exists and pick it manually, and client UI support varies.
- **Skills over MCP (Step 10)** are served as `skill://` resources that the **model** discovers and loads on demand when a task matches, so reusable company procedures work consistently without requiring the user to pick a menu item.

### Why `resourcesChanged()` Only Reaches Open `subscriptions/listen` Streams on the Same Handler
`createMcpHandler` keeps subscription streams in-memory per Worker isolate. When `create_note` or `delete_note` calls `mcpHandler.notify.resourcesChanged()`, any client holding an open `subscriptions/listen` stream on that isolate receives `notifications/resources/list_changed`. On a multi-isolate serverless deployment, cross-isolate fan-out requires a coordinator (such as Durable Objects in later steps); for this single-tenant notes demo, local-isolate notification plus `resources/list` is sufficient.

## Client Support Notes
- **Claude:** Tested the Step 03 connector (`summarize_notes` prompt text + `list_notes` / `get_note` tools) summarizing the Karachi Foods call note.
- **ChatGPT:** Tested via the tools path (`list_notes` and `get_note`) to summarize the Karachi Foods account note and pending follow-ups.
- **MCP Inspector:** Run `npx @modelcontextprotocol/inspector` against `https://learn-mcp-step-03.httpshussnainkhanworkersdev.workers.dev/mcp` (Streamable HTTP) to inspect `note://note_5525c0a7` under **Resources** and `summarize_notes` under **Prompts**.

## In My Words
This Stockroom MCP server gives the sales team a shared place for account notes so customer calls, pricing requests, and follow-ups don't get lost across chats. The AI assistant can save, search, read, and delete notes with tools, expose each note as a read-only `note://{id}` resource, and offer a `summarize_notes` prompt to pull pending follow-ups together.

## Reflection
- **What I learned:** How to expose notes as `note://{id}` resources and a `summarize_notes` prompt alongside tools, and how the three MCP primitives differ in who controls them.
- **What was hard and how I got past it:** Getting resources and prompts to show up when the new Step 03 KV namespace started empty and client UIs didn't surface `/` prompts; creating a note on Step 03 and verifying `resources/list`, `resources/read`, and `prompts/get` in MCP Inspector before running the prompt in Claude and ChatGPT solved it.
- **What I will learn next on my own:** How to add authentication and per-user permissions with Better Auth so each sales rep only accesses their own notes.
