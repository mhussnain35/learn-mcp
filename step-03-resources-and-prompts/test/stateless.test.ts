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
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
      };
    }>;
    resources?: Array<{
      uri: string;
      name: string;
      mimeType?: string;
    }>;
    resourceTemplates?: Array<{
      uriTemplate: string;
      name: string;
    }>;
    contents?: Array<{
      uri: string;
      text?: string;
      mimeType?: string;
    }>;
    prompts?: Array<{
      name: string;
      description?: string;
    }>;
    messages?: Array<{
      role: string;
      content: { type: string; text?: string };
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
  params: Record<string, unknown> = {},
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

describe("MCP server with tools, resources, and prompts", () => {
  it("lists tools with expected annotations", async () => {
    const res = await callMcp(1, "tools/list");
    expect(res.error).toBeUndefined();

    const byName = new Map((res.result?.tools ?? []).map((t) => [t.name, t]));
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
  });

  it("exposes notes as resources via note://{id} and supports resources/list + resources/read", async () => {
    const templatesRes = await callMcp(2, "resources/templates/list");
    expect(templatesRes.error).toBeUndefined();
    expect(
      templatesRes.result?.resourceTemplates?.some(
        (t) => t.uriTemplate === "note://{id}",
      ),
    ).toBe(true);

    const createRes = await callMcp(3, "tools/call", {
      name: "create_note",
      arguments: {
        account: "Lahore Traders",
        title: "Q4 order check-in",
        body: "Confirmed 20 cartons for delivery next Tuesday.",
        category: "order",
      },
    });
    const created = (
      createRes.result?.structuredContent as { note: { id: string } }
    ).note;

    const listRes = await callMcp(4, "resources/list");
    expect(listRes.error).toBeUndefined();
    expect(
      listRes.result?.resources?.some((r) => r.uri === `note://${created.id}`),
    ).toBe(true);

    const readRes = await callMcp(5, "resources/read", {
      uri: `note://${created.id}`,
    });
    expect(readRes.error).toBeUndefined();
    expect(readRes.result?.contents?.[0]?.text).toContain(
      "Confirmed 20 cartons for delivery next Tuesday.",
    );

    const missingRes = await callMcp(6, "resources/read", {
      uri: "note://note_missing",
    });
    expect(missingRes.error).toBeDefined();

    await callMcp(7, "tools/call", {
      name: "delete_note",
      arguments: { id: created.id },
    });
  });

  it("lists and expands the summarize_notes prompt with and without tag", async () => {
    const listRes = await callMcp(8, "prompts/list");
    expect(listRes.error).toBeUndefined();
    expect(
      listRes.result?.prompts?.some((p) => p.name === "summarize_notes"),
    ).toBe(true);

    const getWithTag = await callMcp(9, "prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "order" },
    });
    expect(getWithTag.error).toBeUndefined();
    expect(getWithTag.result?.messages?.[0]?.content.text).toContain("order");

    const getAll = await callMcp(10, "prompts/get", {
      name: "summarize_notes",
      arguments: {},
    });
    expect(getAll.error).toBeUndefined();
    expect(getAll.result?.messages?.[0]?.content.text).toContain("list_notes");
  });
});
