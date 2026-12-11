import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

/**
 * Stateless MCP handler created once at module level.
 * For each incoming request, it invokes `createServer()` to build a fresh McpServer.
 */
const mcpHandler = createMcpHandler(() => createServer());

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
