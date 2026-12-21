import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import type { JWTPayload } from "jose";
import { createAuth, MCP_PATH, mcpResource } from "./auth";
import { billingPage, handleStripeWebhook, type BillingEnv } from "./billing";
import { acceptInvitationPage, consentPage, loginPage, selectCompanyPage } from "./pages";
import { resolveTenant } from "./context";
import { createServer } from "./server";
import type { TenantContext } from "./tenant";

/**
 * Stateless MCP handler created once at module level. It keeps no data
 * between requests: for each request the factory builds a fresh McpServer
 * for the tenant that src/index.ts resolved and passed in `authInfo.extra`.
 */
const mcpHandler = createMcpHandler((ctx) => {
  const tenant = ctx.authInfo?.extra?.tenant as TenantContext | undefined;
  if (!tenant) {
    // Unreachable: /mcp only reaches the handler after the token check.
    throw new Error("MCP request reached the server without a verified caller");
  }
  return createServer({ tenant });
});

// The per-user Durable Object (step 11). The class must be exported from the
// Worker's entrypoint and declared in cloudflare.config.ts under `exports`.
export { UserState } from "./user-state";
// Step 20: one CompanyUsage object per company (plan copy and monthly usage).
export { CompanyUsage } from "./company-usage";

function jsonRpcError(status: number, message: string): Response {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message }, id: null }),
    { status, headers: { "content-type": "application/json" } },
  );
}

async function handleMcp(
  request: Request,
  claims: JWTPayload,
  env: Env,
): Promise<Response> {
  // Company, user, role and tier, once for the whole request.
  const resolved = await resolveTenant(claims, env, request.headers.get("cf-ray") ?? crypto.randomUUID());
  if (!resolved.ok) return jsonRpcError(resolved.status, resolved.message);

  const authorization = request.headers.get("authorization") ?? "";
  return mcpHandler.fetch(request, {
    authInfo: {
      token: authorization.replace(/^(Bearer|DPoP)\s+/i, ""),
      clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
      scopes: typeof claims.scope === "string" ? claims.scope.split(" ") : [],
      expiresAt: claims.exp,
      resource: new URL(mcpResource(env)),
      extra: { tenant: resolved.tenant },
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
      if (pathname === "/accept-invitation") return acceptInvitationPage();
    }

    // Step 20: Stripe's webhook. No sign-in: the Stripe signature is the proof,
    // checked on the raw body inside handleStripeWebhook.
    if (pathname === "/stripe/webhook") return handleStripeWebhook(request, env as unknown as BillingEnv);
    if (request.method === "GET" && pathname === "/billing/done") return billingPage("done");
    if (request.method === "GET" && pathname === "/billing/cancelled") return billingPage("cancelled");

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
  }
} satisfies ExportedHandler<Env>;
