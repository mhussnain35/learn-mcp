/**
 * The tenant context and the helpers every later step uses to name things.
 *
 * The context is resolved once per request in src/index.ts, from the
 * verified access token (company and user) and from the database (role and
 * tier), then handed to every handler. No tool, resource or prompt ever
 * takes a company or user ID as input.
 */

export type CompanyRole = "admin" | "member";
export type Tier = "shared" | "dedicated";

export interface TenantContext {
  /** The company this token speaks for, chosen when the user connected. */
  orgId: string;
  /** The signed-in person. */
  userId: string;
  /** Their role in that company right now, read on every request. */
  role: CompanyRole;
  /** Where the company's data lives (TENANCY.md). Tools never branch on it. */
  tier: Tier;
  /** The Hyperdrive binding for the company's database. Only the router reads it. */
  database: string;
  /** One ID per request, for logs and for background work in later steps. */
  requestId: string;
}

/**
 * What every queue message, Workflow run, task and event carries from step
 * 12 on. The handler re-checks the user's membership and role before acting,
 * because they may have changed since the work was started.
 */
export interface TenantEnvelope {
  orgId: string;
  userId: string;
  requestId: string;
}

export function envelopeOf(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

/** One piece of a name: letters, digits, _ and - only, so it can't fake a separator. */
const PART = /^[A-Za-z0-9_-]{1,128}$/;

function checkPart(part: string): string {
  if (!PART.test(part)) throw new Error(`Not a valid name part: ${JSON.stringify(part)}`);
  return part;
}

/**
 * A KV key (or cache key, or log prefix) inside one company:
 * tenantKey(ctx, "settings") is "org:<orgId>:settings". Two companies can
 * never build the same key, whatever parts they pass.
 */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part");
  return ["org", checkPart(ctx.orgId), ...parts.map(checkPart)].join(":");
}

/**
 * A Durable Object name (step 11): "org:<orgId>:user:<userId>" for per-user
 * state, or "org:<orgId>" for company-wide state. Built from the verified
 * context only, never from tool input.
 */
export function tenantObjectName(
  ctx: Pick<TenantContext, "orgId" | "userId">,
  scope: "user" | "company" = "user",
): string {
  return scope === "user"
    ? tenantKey(ctx, "user", ctx.userId)
    : `org:${checkPart(ctx.orgId)}`;
}

/**
 * An error the model can act on: bad input, a customer or product that isn't
 * there, a permission it doesn't have. Its message goes back to the client as
 * written, so it must never hold another company's data.
 */
export class ToolError extends Error {}

/** One "not found" for a row that is missing and one that belongs to someone else. */
export function notFound(what: string, ids: string[]): ToolError {
  return new ToolError(`${what} not found: ${ids.join(", ")}. Check the ID and try again.`);
}

/** The 403-style answer for a member who calls an admin-only tool. */
export function adminOnly(tool: string, ctx: Pick<TenantContext, "role">): ToolError {
  return new ToolError(
    `403 Forbidden: ${tool} is for managers (company admins) only. Your role in this company is ${ctx.role === "admin" ? "manager" : "staff"}. Ask a manager to do this for you.`,
  );
}
