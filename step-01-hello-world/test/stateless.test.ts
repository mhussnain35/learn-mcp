/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    content?: Array<{ type: string; text?: string }>;
    isError?: boolean;
  };
  error?: {
    code: number;
    message: string;
  };
}

/**
 * Parse a Streamable HTTP MCP response, which may be either `application/json`
 * or `text/event-stream` (SSE).
 */
async function parseMcpResponse(response: Response): Promise<JsonRpcResponse> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const body = await response.text();
    const dataLine = body
      .split("\n")
      .find((line) => line.startsWith("data: "));
    if (!dataLine) {
      throw new Error(`No data line found in SSE response: ${body}`);
    }
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }
  return (await response.json()) as JsonRpcResponse;
}

describe("Stateless MCP server", () => {
  it("handles 20 concurrent greet calls without mixing request state", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Learner-${i + 1}`);

    const responses = await Promise.all(
      names.map(async (name, index) => {
        const res = await SELF.fetch("https://example.com/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: index + 1,
            method: "tools/call",
            params: {
              name: "greet",
              arguments: { name },
            },
          }),
        });

        expect(res.status).toBe(200);
        const payload = await parseMcpResponse(res);
        return { name, index: index + 1, payload };
      }),
    );

    for (const { name, index, payload } of responses) {
      expect(payload.error).toBeUndefined();
      expect(payload.id).toBe(index);
      const text = payload.result?.content?.[0]?.text ?? "";
      expect(text).toContain(name);
    }
  });
});
