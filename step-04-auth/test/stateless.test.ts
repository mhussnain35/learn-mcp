/// <reference types="@cloudflare/vitest-plugin/types" />
import { beforeAll, describe, expect, it } from "vitest";
import { callMcp, connectNewUser, registerClient } from "./helpers";

// The step 3 behaviour, now called as a signed-in user.
let token: string;

beforeAll(async () => {
  const clientId = await registerClient();
  ({ token } = await connectNewUser(clientId, "stateless@example.com"));
});

describe("MCP server with tools, resources, and prompts", () => {
  it("lists tools with expected annotations", async () => {
    const { body } = await callMcp(token, "tools/list");
    expect(body.error).toBeUndefined();

    const byName = new Map((body.result?.tools ?? []).map((t) => [t.name, t]));
    expect(byName.get("list_notes")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_note")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("create_note")?.annotations?.destructiveHint).toBe(false);
    expect(byName.get("delete_note")?.annotations?.destructiveHint).toBe(true);
    expect(byName.get("list_company_members")?.annotations?.readOnlyHint).toBe(true);
  });

  it("exposes notes as resources via note://{id} and supports resources/list + resources/read", async () => {
    const templates = await callMcp(token, "resources/templates/list");
    expect(templates.body.error).toBeUndefined();
    expect(
      templates.body.result?.resourceTemplates?.some((t) => t.uriTemplate === "note://{id}"),
    ).toBe(true);

    const create = await callMcp(token, "tools/call", {
      name: "create_note",
      arguments: {
        account: "Lahore Traders",
        title: "Q4 order check-in",
        body: "Confirmed 20 cartons for delivery next Tuesday.",
        category: "order",
      },
    });
    const created = (create.body.result?.structuredContent as { note: { id: string } }).note;

    const list = await callMcp(token, "resources/list");
    expect(list.body.error).toBeUndefined();
    expect(list.body.result?.resources?.some((r) => r.uri === `note://${created.id}`)).toBe(true);

    const read = await callMcp(token, "resources/read", { uri: `note://${created.id}` });
    expect(read.body.error).toBeUndefined();
    expect(read.body.result?.contents?.[0]?.text).toContain(
      "Confirmed 20 cartons for delivery next Tuesday.",
    );

    const missing = await callMcp(token, "resources/read", { uri: "note://note_missing" });
    expect(missing.body.error).toBeDefined();

    await callMcp(token, "tools/call", { name: "delete_note", arguments: { id: created.id } });
  });

  it("lists and expands the summarize_notes prompt with and without tag", async () => {
    const list = await callMcp(token, "prompts/list");
    expect(list.body.error).toBeUndefined();
    expect(list.body.result?.prompts?.some((p) => p.name === "summarize_notes")).toBe(true);

    const withTag = await callMcp(token, "prompts/get", {
      name: "summarize_notes",
      arguments: { tag: "order" },
    });
    expect(withTag.body.error).toBeUndefined();
    expect(withTag.body.result?.messages?.[0]?.content.text).toContain("order");

    const all = await callMcp(token, "prompts/get", { name: "summarize_notes", arguments: {} });
    expect(all.body.error).toBeUndefined();
    expect(all.body.result?.messages?.[0]?.content.text).toContain("list_notes");
  });
});
