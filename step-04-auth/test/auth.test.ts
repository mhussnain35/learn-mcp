/// <reference types="@cloudflare/vitest-plugin/types" />
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BASE,
  RESOURCE,
  callMcp,
  connectNewUser,
  getAccessToken,
  randomIp,
  registerClient,
  signUp,
} from "./helpers";

let clientId: string;

beforeAll(async () => {
  clientId = await registerClient();
});

function claimsOf(token: string): Record<string, unknown> {
  const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(payload)) as Record<string, unknown>;
}

async function personalCompanyOf(userId: string): Promise<string> {
  const row = await env.AUTH_DB.prepare(
    `SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" LIMIT 1`,
  )
    .bind(userId)
    .first<{ organizationId: string }>();
  return row!.organizationId;
}

describe("discovery and the unauthorized response", () => {
  it("answers /mcp with no token with 401 and a pointer to the resource metadata", async () => {
    const { status, response } = await callMcp(null, "tools/list");
    expect(status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      `resource_metadata="${BASE}/.well-known/oauth-protected-resource/mcp"`,
    );
  });

  it("rejects a forged token", async () => {
    const { status } = await callMcp("not.a.real-token", "tools/list");
    expect(status).toBe(401);
  });

  it("publishes protected resource metadata naming our auth server", async () => {
    const res = await SELF.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
    const body = (await res.json()) as { resource: string; authorization_servers: string[] };
    expect(body.resource).toBe(RESOURCE);
    expect(body.authorization_servers).toEqual([`${BASE}/api/auth`]);
  });

  it("publishes authorization server metadata with CIMD and PKCE", async () => {
    const res = await SELF.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.client_id_metadata_document_supported).toBe(true);
    expect(body.code_challenge_methods_supported).toContain("S256");
    expect(body.grant_types_supported).toEqual(["authorization_code", "refresh_token"]);
  });
});

describe("who is calling", () => {
  it("creates a personal company on first sign-in and puts it in the token", async () => {
    const { token } = await connectNewUser(clientId, "owner@example.com");
    const claims = claimsOf(token);
    expect(claims.aud).toContain(RESOURCE);
    expect(claims.org_id).toBe(await personalCompanyOf(claims.sub as string));

    const row = await env.AUTH_DB.prepare(
      `SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?`,
    )
      .bind(claims.sub, claims.org_id)
      .first<{ role: string }>();
    expect(row?.role).toBe("admin");
  });
});

describe("tenant isolation", () => {
  it("one user can't read, list or delete another user's note", async () => {
    const alice = await connectNewUser(clientId, "alice@example.com");
    const bob = await connectNewUser(clientId, "bob@example.com");

    const created = await callMcp(alice.token, "tools/call", {
      name: "create_note",
      arguments: { account: "Karachi Foods", title: "Secret", body: "Alice only", category: "call" },
    });
    const noteId = (created.body.result?.structuredContent as { note: { id: string } }).note.id;

    const get = await callMcp(bob.token, "tools/call", { name: "get_note", arguments: { id: noteId } });
    expect(get.body.result?.isError).toBe(true);

    const list = await callMcp(bob.token, "tools/call", { name: "list_notes", arguments: {} });
    expect((list.body.result?.structuredContent as { notes: unknown[] }).notes).toEqual([]);

    const read = await callMcp(bob.token, "resources/read", { uri: `note://${noteId}` });
    expect(read.body.error).toBeDefined();

    const del = await callMcp(bob.token, "tools/call", { name: "delete_note", arguments: { id: noteId } });
    expect(del.body.result?.isError).toBe(true);

    // Still there for Alice, under a key that starts with her company and user.
    const mine = await callMcp(alice.token, "tools/call", { name: "get_note", arguments: { id: noteId } });
    expect(mine.body.result?.isError).toBeUndefined();
    const claims = claimsOf(alice.token);
    const keys = await env.NOTES.list({ prefix: `org:${claims.org_id}:user:${claims.sub}:note:` });
    expect(keys.keys.map((k) => k.name)).toContain(
      `org:${claims.org_id}:user:${claims.sub}:note:${noteId}`,
    );
  });
});

describe("roles", () => {
  it("only admins can list company members, and the role is checked on every request", async () => {
    const admin = await connectNewUser(clientId, "admin@example.com");
    const adminClaims = claimsOf(admin.token);
    const companyId = adminClaims.org_id as string;

    // A second person signs up (getting their own company), then is added to
    // the admin's company as a member.
    const memberCookie = await signUp("member@example.com");
    const memberId = (
      await env.AUTH_DB.prepare(`SELECT "id" FROM "user" WHERE "email" = ?`)
        .bind("member@example.com")
        .first<{ id: string }>()
    )!.id;
    await env.AUTH_DB.prepare(
      `INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt") VALUES (?, ?, ?, 'member', ?)`,
    )
      .bind(crypto.randomUUID(), companyId, memberId, new Date().toISOString())
      .run();

    // With two companies, the member is asked to pick one; they pick the admin's.
    const memberToken = await getAccessToken(clientId, memberCookie, (ids) => {
      expect(ids).toContain(companyId);
      return companyId;
    });
    expect(claimsOf(memberToken).org_id).toBe(companyId);

    const denied = await callMcp(memberToken, "tools/call", { name: "list_company_members", arguments: {} });
    expect(denied.body.result?.isError).toBe(true);
    expect(denied.body.result?.content?.[0]?.text).toContain("403");

    const allowed = await callMcp(admin.token, "tools/call", { name: "list_company_members", arguments: {} });
    expect(allowed.body.result?.isError).toBeUndefined();
    const members = (allowed.body.result?.structuredContent as { members: Array<{ email: string; role: string }> }).members;
    expect(members.map((m) => [m.email, m.role])).toEqual([
      ["admin@example.com", "admin"],
      ["member@example.com", "member"],
    ]);

    // Promote, and the very next call sees it: no new token needed.
    await env.AUTH_DB.prepare(`UPDATE "member" SET "role" = 'admin' WHERE "userId" = ? AND "organizationId" = ?`)
      .bind(memberId, companyId)
      .run();
    const promoted = await callMcp(memberToken, "tools/call", { name: "list_company_members", arguments: {} });
    expect(promoted.body.result?.isError).toBeUndefined();

    // Remove, and the same token stops working at once.
    await env.AUTH_DB.prepare(`DELETE FROM "member" WHERE "userId" = ? AND "organizationId" = ?`)
      .bind(memberId, companyId)
      .run();
    const removed = await callMcp(memberToken, "tools/list");
    expect(removed.status).toBe(403);
  });
});

describe("rate limiting", () => {
  it("slows down repeated password guesses from one IP", async () => {
    const ip = randomIp();
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await SELF.fetch(`${BASE}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": ip },
        body: JSON.stringify({ email: "nobody@example.com", password: "wrong-password-123" }),
      });
      statuses.push(res.status);
    }
    expect(statuses).toContain(429);
  });
});
