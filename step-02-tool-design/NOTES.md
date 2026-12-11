Live `/mcp` URL: https://learn-mcp-step-02.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 02: Designing Good Tools — Notes

## How to Run, Test, and Deploy

- **Type-check:** `npm run typecheck` (runs `cf workers types && tsc`)
- **Test:** `npm test` (runs Vitest with `@cloudflare/vitest-plugin` against Miniflare KV, verifying tool annotations and the `create_note` → `list_notes` → `get_note` → `delete_note` flow plus missing-note error recovery)
- **Run locally:** `npm run dev` (starts `cf dev`; MCP endpoint is `/mcp`)
- **Inspect locally:** `npx @modelcontextprotocol/inspector` (connect with **Streamable HTTP** to the local `/mcp` endpoint)
- **Deploy:** `npm run deploy` (runs `cf deploy` for `learn-mcp-step-02` with KV namespace `NOTES` = `cd1306bc08064afeaae8b4967b9bf596`)

## What Was Built

- **Notes toolset (`src/server.ts`):** `list_notes`, `get_note`, `create_note`, and `delete_note` backed by Cloudflare Workers KV (`NOTES` in `cloudflare.config.ts`).
- **Schemas & structured output:** Tight Zod 4 `inputSchema` and `outputSchema` (`z.object(...)`, `category` enum, `.trim().min(1).max(...)`, `.describe()`), returning `structuredContent` alongside human-readable text summaries.
- **Safety annotations & recoverable errors:** `readOnlyHint: true` on `list_notes` and `get_note`, `destructiveHint: true` on `delete_note`, and `isError: true` messages that guide the model to call `list_notes` when an ID is missing.
- **Bad vs. good comparison:** Deliberately vague `do_note` example in `src/bad-tool-example.ts` and side-by-side comparison in `TOOL_DESIGN_COMPARISON.md`.

## Five Test Prompts (Claude & ChatGPT)

1. *"I just spoke with Ali at Karachi Foods—save a call note that he wants an updated price list by Friday."* (tests `create_note`)
2. *"Show me all my notes for Karachi Foods."* (tests `list_notes` with `account` filter)
3. *"Open the full details of that Karachi Foods note."* (tests `get_note` using the ID from `list_notes`)
4. *"Delete the Karachi Foods price list note now that we sent it."* (tests `delete_note` and host confirmation via `destructiveHint: true`)
5. *"Check if there's a note with ID `note_doesnotexist`."* (tests recoverable `isError` guidance to call `list_notes`)

## In My Words

Stockroom's MCP server now handles real account notes (`list_notes`, `get_note`, `create_note`, `delete_note`) stored in Workers KV so any Worker instance can read and write the same notes. Splitting reads from writes, tightening the Zod schemas, and adding `readOnlyHint` and `destructiveHint` annotations lets Claude and ChatGPT pick the right tool and ask before deleting.

## Reflection

- **What I learned:** Tool names, descriptions, Zod schemas, structured outputs, and annotations are the actual interface the model uses—good tool design prevents wrong calls and keeps context small, and Workers KV keeps state shared across stateless Worker copies.
- **What was hard and how I got past it:** Moving from Wrangler to `cf` with `@cloudflare/vite-plugin` and Node 24 (`nvm`) took extra setup and browser OAuth sign-in, which we resolved by migrating to `cloudflare.config.ts`, creating a dedicated `learn-mcp-step-02-notes` KV namespace, and verifying everything with Vitest before deploying.
- **What I will learn next on my own:** How to expose read-only data and reusable templates using MCP Resources and Prompts in Step 03, and how to handle practice questions in the CCDV-F 1.1 style.
