import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Create a fresh stateless McpServer instance for a single request.
 * Nothing request-specific is stored at module scope.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet",
      description:
        "Return a friendly greeting for a person's name. Use this when the user asks to greet someone or say hello.",
      inputSchema: z.object({
        name: z
          .string()
          .trim()
          .min(1)
          .describe("The name of the person to greet"),
      }),
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ name }) => {
      return {
        content: [
          {
            type: "text",
            text: `Hello, ${name}! Welcome to Stockroom's MCP server.`,
          },
        ],
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Current Time",
      description:
        "Return the current date and time, optionally in a specific IANA timezone (e.g. 'UTC', 'Asia/Karachi', 'America/New_York'). Use this when the user asks for the current time or date.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe(
            "Optional IANA timezone identifier, such as 'UTC' or 'Asia/Karachi'. Defaults to UTC.",
          ),
      }),
      annotations: {
        readOnlyHint: true,
      },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      try {
        const formatted = new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: tz,
        }).format(new Date());

        return {
          content: [
            {
              type: "text",
              text: `Current time (${tz}): ${formatted}`,
            },
          ],
        };
      } catch {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${tz}". Please pass a valid IANA timezone such as "UTC" or "Asia/Karachi".`,
            },
          ],
        };
      }
    },
  );

  return server;
}
