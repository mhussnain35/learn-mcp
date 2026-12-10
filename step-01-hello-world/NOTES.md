Live `/mcp` URL: https://learn-mcp-step-01.httpshussnainkhanworkersdev.workers.dev/mcp

# Step 01: Hello World — Notes

## How to Run, Test, and Deploy

- **Type-check:** `npm run typecheck` (runs `wrangler types && tsc`)
- **Test:** `npm test` (runs Vitest with `@cloudflare/vitest-plugin`, including 20 concurrent `greet` calls)
- **Run locally:** `npm run dev` (starts Wrangler on `http://localhost:8787`; MCP endpoint is `http://localhost:8787/mcp`)
- **Inspect locally:** `npx @modelcontextprotocol/inspector` (connect with **Streamable HTTP** to `http://localhost:8787/mcp`)
- **Deploy:** `npm run deploy` (deploys `learn-mcp-step-01` to Cloudflare Workers)

## In My Words

A Stockroom's MCP server right now at its very first step so it keep things simple give it a name and it will greeet that person or give it a timezone and it will tell you the exact time in that timezone. At this point it's just a simple way to check a connection works before any bigger feature comes along.

## Reflection

- **What I learned:** How to build a remote MCP server with tools like `greet` or `get_time` and connect it to Claude and GPT as custom plugins.
- **What was hard and how I got past it:** Probably getting the client to connect to the remote server and find it tools, I got past it by testing each tool with simple request until both tools replied correctly.
- **What I will learn next on my own:** How to secure the server with authentication as this one work without any auth and then add tools that work with actual data.
