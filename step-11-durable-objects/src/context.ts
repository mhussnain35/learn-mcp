/**
 * Resolve the tenant context once per request, from the verified token and
 * the database. Nothing here reads tool input.
 *
 * - Company and user: from the token (org_id, sub). A token speaks for one
 *   company for its whole life; to work in another, the user reconnects.
 * - Role: from the D1 member table on every request, so a removed member or
 *   a demoted admin loses access on the next call, not when the token runs
 *   out (book lesson 18.14).
 * - Tier and database: from the tenant router.
 */
import type { JWTPayload } from "jose";
import { placementFor, type RouterEnv } from "./router";
import type { CompanyRole, TenantContext } from "./tenant";

export type Resolved = { ok: true; tenant: TenantContext } | { ok: false; status: 403; message: string };

/** The caller's role in a company right now, or null if they are not a member. */
export async function currentRole(db: D1Database, userId: string, orgId: string): Promise<CompanyRole | null> {
  const row = await db
    .prepare(`SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ? LIMIT 1`)
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!row) return null;
  // Better Auth stores several roles comma-separated; admin (or owner) wins.
  const roles = row.role.split(",").map((r) => r.trim());
  return roles.includes("admin") || roles.includes("owner") ? "admin" : "member";
}

export async function resolveTenant(
  claims: JWTPayload,
  env: RouterEnv & { AUTH_DB: D1Database },
  requestId: string = crypto.randomUUID(),
): Promise<Resolved> {
  const userId = typeof claims.sub === "string" ? claims.sub : undefined;
  const orgId = typeof claims.org_id === "string" ? claims.org_id : undefined;
  if (!userId || !orgId) {
    return { ok: false, status: 403, message: "This access token has no user or company. Disconnect and reconnect the server to sign in again." };
  }

  const role = await currentRole(env.AUTH_DB, userId, orgId);
  if (!role) {
    return {
      ok: false,
      status: 403,
      message: "You are no longer a member of the company you connected with. Disconnect and reconnect, then choose a company you belong to.",
    };
  }

  const { tier, database } = await placementFor(env, orgId);
  return { ok: true, tenant: { orgId, userId, role, tier, database, requestId } };
}
