/**
 * Companies and members, in the Better Auth tables in D1.
 *
 * The organization plugin's own endpoints expect a signed-in browser session,
 * but MCP calls carry an OAuth access token, so the admin tools write through
 * Better Auth's database adapter instead, inside the tenant context: the
 * company is always the caller's, and the admin check happens here.
 * Accepting an invitation stays with the plugin, on a signed-in page
 * (/accept-invitation), where it checks the email matches and is verified.
 */
import { z } from "zod";
import { createAuth, type AuthEnv } from "./auth";
import { type CompanyRole, type TenantContext, ToolError } from "./tenant";

export const INVITE_DAYS = 7;

export const CompanySchema = z.object({
  companyId: z.string(),
  name: z.string(),
  role: z.string(),
  current: z.boolean(),
});
export type Company = z.infer<typeof CompanySchema>;

export const CompanyMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  joinedAt: z.string(),
});
export type CompanyMember = z.infer<typeof CompanyMemberSchema>;

/** Every company the signed-in user belongs to, marking the one this connection is for. */
export async function listMyCompanies(db: D1Database, ctx: TenantContext): Promise<Company[]> {
  const { results } = await db
    .prepare(
      `SELECT o."id" AS companyId, o."name" AS name, m."role" AS role
         FROM "member" m JOIN "organization" o ON o."id" = m."organizationId"
        WHERE m."userId" = ?
        ORDER BY m."createdAt" ASC`,
    )
    .bind(ctx.userId)
    .all<{ companyId: string; name: string; role: string }>();
  return results.map((r) => ({ ...r, current: r.companyId === ctx.orgId }));
}

/** Members of the caller's company. */
export async function listCompanyMembers(db: D1Database, ctx: TenantContext): Promise<CompanyMember[]> {
  const { results } = await db
    .prepare(
      `SELECT m."userId" AS userId, u."name" AS name, u."email" AS email,
              m."role" AS role, m."createdAt" AS joinedAt
         FROM "member" m JOIN "user" u ON u."id" = m."userId"
        WHERE m."organizationId" = ?
        ORDER BY m."createdAt" ASC`,
    )
    .bind(ctx.orgId)
    .all<{ userId: string; name: string; email: string; role: string; joinedAt: string | number }>();
  return results.map((r) => ({ ...r, joinedAt: new Date(r.joinedAt).toISOString() }));
}

async function adapterFor(env: AuthEnv) {
  return (await createAuth(env).$context).adapter;
}

export interface Invitation {
  invitationId: string;
  email: string;
  role: CompanyRole;
  expiresAt: string;
  acceptUrl: string;
  alreadyInvited: boolean;
}

/** Invite someone to the caller's company. The caller must be an admin (checked by the tool). */
export async function inviteMember(env: AuthEnv, ctx: TenantContext, email: string, role: CompanyRole): Promise<Invitation> {
  const db = env.AUTH_DB;
  const address = email.trim().toLowerCase();

  const member = await db
    .prepare(
      `SELECT 1 FROM "member" m JOIN "user" u ON u."id" = m."userId"
        WHERE m."organizationId" = ? AND lower(u."email") = ?`,
    )
    .bind(ctx.orgId, address)
    .first();
  if (member) throw new ToolError(`${address} is already a member of this company.`);

  const acceptUrl = (id: string) => new URL(`/accept-invitation?id=${encodeURIComponent(id)}`, env.BETTER_AUTH_URL).href;

  // Asking twice gives back the same open invitation rather than a second one.
  const open = await db
    .prepare(
      `SELECT "id", "role", "expiresAt" FROM "invitation"
        WHERE "organizationId" = ? AND lower("email") = ? AND "status" = 'pending' AND "expiresAt" > ?`,
    )
    .bind(ctx.orgId, address, Date.now())
    .first<{ id: string; role: CompanyRole; expiresAt: number | string }>();
  if (open) {
    return {
      invitationId: open.id,
      email: address,
      role: open.role,
      expiresAt: new Date(open.expiresAt).toISOString(),
      acceptUrl: acceptUrl(open.id),
      alreadyInvited: true,
    };
  }

  const adapter = await adapterFor(env);
  const expiresAt = new Date(Date.now() + INVITE_DAYS * 24 * 3600 * 1000);
  const created = await adapter.create<Record<string, unknown>, { id: string }>({
    model: "invitation",
    data: {
      organizationId: ctx.orgId,
      email: address,
      role,
      status: "pending",
      expiresAt,
      createdAt: new Date(),
      inviterId: ctx.userId,
    },
  });
  return {
    invitationId: created.id,
    email: address,
    role,
    expiresAt: expiresAt.toISOString(),
    acceptUrl: acceptUrl(created.id),
    alreadyInvited: false,
  };
}

/**
 * Remove someone from the caller's company. They lose access on their next
 * call, because src/index.ts checks membership on every request.
 */
export async function removeMember(env: AuthEnv, ctx: TenantContext, email: string): Promise<{ email: string; name: string }> {
  const db = env.AUTH_DB;
  const address = email.trim().toLowerCase();
  const target = await db
    .prepare(
      `SELECT m."id" AS memberId, m."userId" AS userId, m."role" AS role, u."name" AS name
         FROM "member" m JOIN "user" u ON u."id" = m."userId"
        WHERE m."organizationId" = ? AND lower(u."email") = ?`,
    )
    .bind(ctx.orgId, address)
    .first<{ memberId: string; userId: string; role: string; name: string }>();
  // Same answer whether they don't exist or belong to another company.
  if (!target) throw new ToolError(`${address} is not a member of this company.`);
  if (target.userId === ctx.userId) {
    throw new ToolError("You can't remove yourself. Ask another admin, or leave the company from the app.");
  }
  if (target.role.split(",").map((r) => r.trim()).some((r) => r === "admin" || r === "owner")) {
    const admins = await db
      .prepare(`SELECT count(*) AS n FROM "member" WHERE "organizationId" = ? AND ("role" LIKE '%admin%' OR "role" LIKE '%owner%')`)
      .bind(ctx.orgId)
      .first<{ n: number }>();
    if ((admins?.n ?? 0) <= 1) throw new ToolError("That is the company's last admin. Make someone else an admin first.");
  }

  const adapter = await adapterFor(env);
  await adapter.delete({ model: "member", where: [{ field: "id", value: target.memberId }] });
  // Any open invitation for them goes too, so they can't walk back in with it.
  await db
    .prepare(`UPDATE "invitation" SET "status" = 'canceled' WHERE "organizationId" = ? AND lower("email") = ? AND "status" = 'pending'`)
    .bind(ctx.orgId, address)
    .run();
  return { email: address, name: target.name };
}
