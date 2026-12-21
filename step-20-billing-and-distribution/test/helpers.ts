/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { SELF } from "cloudflare:test";
import { expect } from "vitest";

export const BASE = "http://localhost";
export const RESOURCE = `${BASE}/mcp`;
const REDIRECT_URI = "http://127.0.0.1:9999/callback";

export interface JsonRpcResponse {
  result?: {
    tools?: Array<{ name: string; annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean } }>;
    resources?: Array<{ uri: string; name: string }>;
    resourceTemplates?: Array<{ uriTemplate: string; name: string }>;
    contents?: Array<{ uri: string; text?: string }>;
    prompts?: Array<{ name: string }>;
    messages?: Array<{ role: string; content: { type: string; text?: string } }>;
    content?: Array<{ type: string; text?: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
  error?: { code: number; message: string };
}

/** Parse a Streamable HTTP MCP response: JSON or a one-event SSE stream. */
export async function parseMcpResponse(response: Response): Promise<JsonRpcResponse> {
  const contentType = response.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const body = await response.text();
    const dataLine = body.split("\n").find((line) => line.startsWith("data: "));
    if (!dataLine) throw new Error(`No data line in SSE response: ${body}`);
    return JSON.parse(dataLine.slice("data: ".length)) as JsonRpcResponse;
  }
  return (await response.json()) as JsonRpcResponse;
}

function cookieFrom(res: Response): string {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
}

async function json(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(`Expected JSON (${res.status}): ${text.slice(0, 300)}`);
  }
}

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return btoa(String.fromCharCode(...arr)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Register a public test client through Dynamic Client Registration. */
export async function registerClient(): Promise<string> {
  const res = await SELF.fetch(`${BASE}/api/auth/oauth2/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test MCP client",
      redirect_uris: [REDIRECT_URI],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  const body = await json(res);
  expect(res.status, JSON.stringify(body)).toBeLessThan(300);
  return body.client_id as string;
}

export function randomIp(): string {
  const n = crypto.getRandomValues(new Uint8Array(3));
  return `10.${n[0]}.${n[1]}.${n[2]}`;
}

/** Sign up a new user and return their session cookie. */
export async function signUp(email: string, name = email.split("@")[0]): Promise<string> {
  const res = await SELF.fetch(`${BASE}/api/auth/sign-up/email`, {
    method: "POST",
    // Each test user signs up from their own IP, so the sign-up rate limit
    // (a few per IP per 10 seconds) doesn't trip between tests.
    headers: { "content-type": "application/json", origin: BASE, "cf-connecting-ip": randomIp() },
    body: JSON.stringify({ email, name, password: "correct-horse-battery" }),
  });
  const body = await json(res);
  expect(res.status, JSON.stringify(body)).toBe(200);
  return cookieFrom(res);
}

/** Get the signed query string from a redirect to one of our pages. */
function signedQueryFrom(location: string): string {
  return new URL(location, BASE).search.slice(1);
}

/**
 * Run the whole authorization code flow with PKCE for a signed-in user, the
 * same steps Claude and ChatGPT take, and return the access token.
 * `pickCompany` answers the company picker if it appears.
 */
export async function getAccessToken(
  clientId: string,
  cookie: string,
  pickCompany?: (orgIds: string[]) => string,
): Promise<string> {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));

  const authorize = new URL(`${BASE}/api/auth/oauth2/authorize`);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    scope: "openid profile email offline_access",
    state: "test-state",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: RESOURCE,
  }).toString();

  let res = await SELF.fetch(authorize, { headers: { cookie }, redirect: "manual" });
  let location = res.headers.get("location") ?? "";
  expect(res.status, `authorize: ${await res.clone().text()}`).toBe(302);

  const headers = { "content-type": "application/json", accept: "application/json", cookie, origin: BASE };

  if (new URL(location, BASE).pathname === "/select-company") {
    const listRes = await SELF.fetch(`${BASE}/api/auth/organization/list`, { headers: { cookie } });
    const orgs = (await listRes.json()) as Array<{ id: string }>;
    if (!pickCompany) throw new Error("Unexpected company picker for a user with one company");
    const chosen = pickCompany(orgs.map((o) => o.id));
    const setRes = await SELF.fetch(`${BASE}/api/auth/organization/set-active`, {
      method: "POST",
      headers,
      body: JSON.stringify({ organizationId: chosen }),
    });
    expect(setRes.status).toBe(200);
    const contRes = await SELF.fetch(`${BASE}/api/auth/oauth2/continue`, {
      method: "POST",
      headers,
      body: JSON.stringify({ postLogin: true, oauth_query: signedQueryFrom(location) }),
    });
    const cont = await json(contRes);
    expect(contRes.status, JSON.stringify(cont)).toBe(200);
    location = cont.url as string;
  }

  if (new URL(location, BASE).pathname === "/consent") {
    const consentRes = await SELF.fetch(`${BASE}/api/auth/oauth2/consent`, {
      method: "POST",
      headers,
      body: JSON.stringify({ accept: true, oauth_query: signedQueryFrom(location) }),
    });
    const consent = await json(consentRes);
    expect(consentRes.status, JSON.stringify(consent)).toBe(200);
    location = consent.url as string;
  }

  const callback = new URL(location);
  expect(`${callback.origin}${callback.pathname}`, location).toBe(REDIRECT_URI);
  const code = callback.searchParams.get("code");
  expect(code, location).toBeTruthy();

  res = await SELF.fetch(`${BASE}/api/auth/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: code!,
      redirect_uri: REDIRECT_URI,
      client_id: clientId,
      code_verifier: verifier,
      resource: RESOURCE,
    }).toString(),
  });
  const token = await json(res);
  expect(res.status, JSON.stringify(token)).toBe(200);
  return token.access_token as string;
}

let nextId = 1;

/** Call the MCP server as the holder of `token`. */
export async function callMcp(
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; body: JsonRpcResponse; response: Response }> {
  const response = await SELF.fetch(RESOURCE, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      // Real clients always send Host; the MCP handler checks it.
      host: "localhost",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const body = await parseMcpResponse(response.clone());
  return { status: response.status, body, response };
}

/** Sign up a fresh user and connect them, returning their access token. */
export async function connectNewUser(clientId: string, email: string, plan: "free" | "pro" | "team" = "team"): Promise<{ token: string; cookie: string }> {
  const cookie = await signUp(email);
  const token = await getAccessToken(clientId, cookie);
  await setPlanFor(orgOf(token), plan);
  return { token, cookie };
}

/**
 * Puts a company on a plan, as the database superuser (a test shortcut: the
 * real path is Stripe's webhook). Test companies start on Team so that older
 * tests are not stopped by the Free plan's limits; billing tests ask for Free.
 */
export async function setPlanFor(orgId: string, plan: "free" | "pro" | "team"): Promise<void> {
  const db = new Client({ connectionString: env.ADMIN_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
  try {
    await db.query(
      `INSERT INTO company_plans (org_id, plan_id) VALUES ($1, $2)
       ON CONFLICT (org_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, updated_at = now()`,
      [orgId, plan],
    );
  } finally {
    await db.end();
  }
}

/** The company (org_id) an access token carries. */
export function orgOf(token: string): string {
  const payload = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return (JSON.parse(atob(payload)) as { org_id: string }).org_id;
}

/** Call one tool once and return its result, exactly as the server answered. */
export async function callToolRaw(token: string, name: string, args: Record<string, unknown> = {}) {
  const { body } = await callMcp(token, "tools/call", { name, arguments: args });
  if (body.error) throw new Error(`${name}: ${body.error.message}`);
  return body.result!;
}

/**
 * Call one tool and return its result. A destructive tool answers its first
 * call with CONFIRMATION_REQUIRED and a token (step 16); like a user who
 * agrees, this sends the same call again with the token. Use callToolRaw to
 * see the challenge itself.
 */
export async function callTool(token: string, name: string, args: Record<string, unknown> = {}) {
  const result = await callToolRaw(token, name, args);
  const text = (result.content?.[0] as { text?: string } | undefined)?.text ?? "";
  const match = /^CONFIRMATION_REQUIRED:.*confirmation_token "([^"]+)"/s.exec(text);
  if (result.isError && match) return callToolRaw(token, name, { ...args, confirmation_token: match[1] });
  return result;
}
