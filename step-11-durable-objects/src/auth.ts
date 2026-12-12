import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";

/** The bindings the auth server needs. */
export interface AuthEnv {
  AUTH_DB: D1Database;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
}

/** Path of the MCP endpoint, and so of the protected resource. */
export const MCP_PATH = "/mcp";

/** Scopes the server offers. `offline_access` lets clients refresh tokens. */
export const SCOPES = ["openid", "profile", "email", "offline_access"] as const;

/** The canonical resource URL that every access token is bound to. */
export function mcpResource(env: Pick<AuthEnv, "BETTER_AUTH_URL">): string {
  return new URL(MCP_PATH, env.BETTER_AUTH_URL).href;
}

/** IDs of every company the user belongs to, oldest membership first. */
async function companiesOf(db: D1Database, userId: string): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT "organizationId" FROM "member" WHERE "userId" = ? ORDER BY "createdAt" ASC`,
    )
    .bind(userId)
    .all<{ organizationId: string }>();
  return results.map((r) => r.organizationId);
}

/**
 * Build the Better Auth instance for one request. Nothing is cached in module
 * memory: the config is cheap to build, and the data lives in D1.
 */
export function createAuth(
  env: AuthEnv,
  // Only for Better Auth's CLI (auth.cli.ts), which reads the plugins to
  // generate the D1 schema and runs in Node, where there is no D1 binding.
  overrides: { database?: Parameters<typeof betterAuth>[0]["database"] } = {},
) {
  const db = env.AUTH_DB;
  const resource = mcpResource(env);

  const auth = betterAuth({
    // Where the auth server lives. Issuer, cookie domain and redirect checks
    // all come from this, so it must be the Worker's public URL.
    baseURL: env.BETTER_AUTH_URL,
    // Signs session cookies and the signed OAuth query. A Worker secret in
    // production, `.dev.vars` locally; never committed.
    secret: env.BETTER_AUTH_SECRET,
    // Better Auth talks to D1 directly; D1 holds auth data only.
    database: overrides.database ?? db,
    // The sign-in method for this step: email and password on our /login page.
    emailAndPassword: { enabled: true },
    // Only our own origin may call the auth endpoints with cookies.
    trustedOrigins: [new URL(env.BETTER_AUTH_URL).origin],
    // Slow down password guessing and registration spam. Limits are kept in
    // D1 because a Worker's memory is not shared between copies.
    rateLimit: { enabled: true, storage: "database" },
    // Cloudflare puts the caller's real IP in this header.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    // The JWT plugin's /token route hands out session JWTs; MCP clients get
    // their tokens from /oauth2/token instead, so we switch it off.
    disabledPaths: ["/token"],
    databaseHooks: {
      user: {
        create: {
          // Every new user gets a personal company where they are admin.
          after: async (user) => {
            await auth.api.createOrganization({
              body: {
                name: `${user.name || user.email}'s company`,
                slug: `personal-${user.id.toLowerCase()}`,
                userId: user.id,
                keepCurrentActiveOrganization: true,
              },
            });
          },
        },
      },
      session: {
        create: {
          // Start every session in the user's oldest company, so a user with
          // one company never has to pick.
          before: async (session) => {
            const [first] = await companiesOf(db, session.userId);
            return {
              data: { ...session, activeOrganizationId: first ?? null },
            };
          },
        },
      },
    },
    plugins: [
      // Signs access tokens as JWTs and publishes the keys at /jwks, so
      // requireMcpAuth can verify tokens without a database call.
      // disableSettingJwtHeader stops it adding a JWT header to every session
      // response, which MCP doesn't use.
      jwt({ disableSettingJwtHeader: true }),

      // Companies (tenants) and roles. The creator of a company is its admin;
      // everyone else joins as member.
      // Invitations are written by the invite_member tool and accepted on our
      // /accept-invitation page. The server sends no email, so only a user
      // whose email matches the invitation and is verified may accept.
      organization({ creatorRole: "admin", requireEmailVerificationOnInvitation: true }),

      // The OAuth 2.1 server for MCP (built on oauth-provider, so no separate
      // oauthProvider() plugin). It serves the discovery documents and binds
      // every token to `resource`.
      mcp({
        resource,
        loginPage: "/login",
        consentPage: "/consent",
        scopes: [...SCOPES],
        // Users sign in through the browser; no machine-to-machine tokens.
        grantTypes: ["authorization_code", "refresh_token"],
        // After sign-in, a user in more than one company picks which one this
        // connection is for. That choice becomes the consent's reference ID
        // and then the token's org_id claim.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, session, isContinuation }) => {
            const companies = await companiesOf(db, user.id);
            // One company: nothing to choose.
            if (companies.length === 1) return false;
            // Several: always ask on the way in. On the way back from the
            // picker, check the session really holds one of their companies.
            if (!isContinuation) return true;
            const active = session.activeOrganizationId as string | null | undefined;
            return !(active && companies.includes(active));
          },
          consentReferenceId: async ({ user, session }) => {
            const companies = await companiesOf(db, user.id);
            const active = session.activeOrganizationId as string | null | undefined;
            if (active && companies.includes(active)) return active;
            // A brand-new user's session can start before their personal
            // company exists, so with exactly one company, use it.
            if (companies.length === 1) return companies[0];
            throw new Error("No company selected for this connection");
          },
        },
        // Put the chosen company in the access token. Only the company ID goes
        // in: the role is read from D1 on every request, so a demotion or
        // removal takes effect on the next call, not when the token expires.
        customAccessTokenClaims: ({ referenceId }) =>
          referenceId ? { org_id: referenceId } : {},
        // Fallback for clients that don't support CIMD yet: open Dynamic
        // Client Registration, which the MCP spec still allows. "infer" picks
        // native or web from the redirect URIs a client registers.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        clientRegistrationDefaultApplicationType: "infer",
      }),

      // Client ID Metadata Documents: the client_id is an HTTPS URL to a JSON
      // document describing the client (ChatGPT uses
      // https://chatgpt.com/oauth/client.json). The profile pins the draft
      // that MCP 2026-07-28 requires.
      cimd({
        fetchClientMetadataResource,
        metadataProfile: "mcp-2026-07-28",
      }),
    ],
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
