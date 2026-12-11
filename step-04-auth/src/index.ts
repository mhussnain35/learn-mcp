import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import type { JWTPayload } from "jose";
import { createAuth, MCP_PATH, mcpResource } from "./auth";
import { consentPage, loginPage, selectCompanyPage } from "./pages";
import { type Caller, type CompanyRole, createServer } from "./server";

/**
 * Stateless MCP handler created once at module level. It keeps no data
 * between requests: for each request the factory builds a fresh McpServer
 * for the caller that src/index.ts verified and passed in `authInfo.extra`.
 */
const mcpHandler = createMcpHandler((ctx) => {
  const caller = ctx.authInfo?.extra?.caller as Caller | undefined;
  if (!caller) {
    // Unreachable: /mcp only reaches the handler after the token check.
    throw new Error("MCP request reached the server without a verified caller");
  }
  return createServer({
    caller,
    onNotesChanged: () => mcpHandler.notify.resourcesChanged(),
  });
});

function jsonRpcError(status: number, message: string): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }),
    { status, headers: { "content-type": "application/json" } },
  );
}

/** The caller's current role in a company, or null if they are not a member. */
async function currentRole(
  db: D1Database,
  userId: string,
  orgId: string,
): Promise<CompanyRole | null> {
  const row = await db
    .prepare(
      `SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1`,
    )
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  // Better Auth stores several roles comma-separated; admin (or owner) wins.
  const roles = row.role.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

async function handleMcp(
  request: Request,
  claims: JWTPayload,
  env: Env,
): Promise<Response> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
  if (!userId || !orgId) {
    return jsonRpcError(
      403,
      "This access token has no user or company. Disconnect and reconnect the server to sign in again.",
    );
  }

  // Look the role up on every request, so removal or demotion takes effect
  // on the next call rather than when the token expires.
  const role = await currentRole(env.AUTH_DB, userId, orgId);
  if (!role) {
    return jsonRpcError(
      403,
      "You are no longer a member of the company you connected with. Reconnect and choose another company.",
    );
  }

  const caller: Caller = { userId, orgId, role };
  const authorization = request.headers.get("authorization") ?? "";
  return mcpHandler.fetch(request, {
    authInfo: {
      token: authorization.replace(/^(Bearer|DPoP)\s+/i, ""),
      clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
      scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
      expiresAt: claims.exp,
      resource: new URL(mcpResource(env)),
      extra: { caller },
    },
  });
}

export default {
  async fetch(
    request: Request,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    // Pages shown in the browser during sign-in.
    if (request.method === "GET") {
      if (pathname === "/login") return loginPage();
      if (pathname === "/select-company") return selectCompanyPage();
      if (pathname === "/consent") return consentPage();
    }

    const auth = createAuth(env);

    // Better Auth: sign-in, OAuth endpoints (/api/auth/oauth2/*), JWKS, and
    // the discovery documents clients look for under /.well-known/.
    if (pathname.startsWith("/api/auth/") || pathname.startsWith("/.well-known/")) {
      return auth.handler(request);
    }

    if (pathname === MCP_PATH) {
      // CORS preflight carries no token; let the MCP handler answer it.
      if (request.method === "OPTIONS") return mcpHandler(request, env, ctx);
      const protectedHandler = requireMcpAuth(
        auth,
        (req, claims) => handleMcp(req, claims, env),
        { resource: mcpResource(env) },
      );
      return protectedHandler(request);
    }

    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
