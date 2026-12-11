/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

interface JsonRpcResponse {
  jsonrpc: string;
  id: number | string;
  result?: {
    tools?: Array<{
      name: string;
      annotations?: {
        title?: string;
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
      };
    }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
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

async function callMcp(
  id: number,
  method: string,
  params: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  const res = await SELF.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    }),
  });
  expect(res.status).toBe(200);
  return parseMcpResponse(res);
}

describe("Notes MCP server (Workers KV)", () => {
  it("lists all four notes tools with expected safety annotations", async () => {
    const res = await callMcp(1, "tools/list", {});
    expect(res.error).toBeUndefined();

    const tools = res.result?.tools ?? [];
    const byName = new Map(tools.map((t) => [t.name, t]));

    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.readOnlyHint).toBe(false);
    expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("creates, lists, fetches, and deletes a note across stateless requests", async () => {
    const createRes = await callMcp(2, "tools/call", {
      name: "create_note",
      arguments: {
        account: "Karachi Foods",
        title: "Price list follow-up",
        body: "Called Ali at Karachi Foods; wants an updated price list on Friday.",
        category: "call",
      },
    });
    expect(createRes.error).toBeUndefined();
    expect(createRes.result?.isError).toBeUndefined();

    const createdNote = (
      createRes.result?.structuredContent as { note: { id: string; account: string } }
    ).note;
    expect(createdNote.id).toMatch(/^note_/);
    expect(createdNote.account).toBe("Karachi Foods");

    const listRes = await callMcp(3, "tools/call", {
      name: "list_notes",
      arguments: { account: "karachi" },
    });
    const listData = listRes.result?.structuredContent as {
      notes: Array<{ id: string; body?: string }>;
      totalReturned: number;
    };
    expect(listData.totalReturned).toBeGreaterThanOrEqual(1);
    expect(listData.notes.some((n) => n.id === createdNote.id)).toBe(true);
    // Summaries omit the full body to keep context small
    expect(listData.notes[0]?.body).toBeUndefined();

    const getRes = await callMcp(4, "tools/call", {
      name: "get_note",
      arguments: { id: createdNote.id },
    });
    const fetched = (
      getRes.result?.structuredContent as { note: { id: string; body: string } }
    ).note;
    expect(fetched.body).toContain("Karachi Foods");

    const deleteRes = await callMcp(5, "tools/call", {
      name: "delete_note",
      arguments: { id: createdNote.id },
    });
    expect(
      (deleteRes.result?.structuredContent as { deletedId: string }).deletedId,
    ).toBe(createdNote.id);

    const missingRes = await callMcp(6, "tools/call", {
      name: "get_note",
      arguments: { id: createdNote.id },
    });
    expect(missingRes.result?.isError).toBe(true);
    expect(missingRes.result?.content?.[0]?.text).toContain("list_notes");
  });
});
