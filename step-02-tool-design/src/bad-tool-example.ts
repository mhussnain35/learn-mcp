import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately badly designed tool kept in a separate file for comparison
 * (not registered on the live server).
 *
 * Anti-patterns demonstrated:
 * 1. Vague name (`do_note`) that mixes reads, writes, and deletes into one tool.
 * 2. Missing description — the model has to guess what it does and when to call it.
 * 3. Loose schema (`z.string()`, `z.unknown()`) with no enums, length limits, or `.describe()`.
 * 4. No annotations — hosts cannot tell a safe read from a destructive delete.
 * 5. No `outputSchema` or `structuredContent`, and opaque errors (`ERR_404`) instead of recoverable guidance.
 */
export function registerBadToolExample(server: McpServer): void {
  server.registerTool(
    "do_note",
    {
      inputSchema: z.object({
        action: z.string(),
        id: z.string().optional(),
        data: z.unknown().optional(),
      }),
    },
    async () => {
      return {
        isError: true,
        content: [{ type: "text", text: '{"error":"ERR_404"}' }],
      };
    },
  );
}
