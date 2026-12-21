/**
 * The tenant router: the one place that turns a tenant context into a
 * database connection, and the only code that opens a transaction or sets
 * the company.
 *
 * - Shared tier: the HYPERDRIVE binding, in front of the shared tables.
 * - Dedicated tier: the company's own Hyperdrive binding (for example
 *   HYPERDRIVE_ENTERPRISE), in front of its own Neon database.
 *
 * Both run the same migrations, with row-level security on, so every query
 * sets the company for its transaction either way. Tools call forTenant and
 * never learn which tier they are on.
 */
import { Client } from "pg";
import { withSpan } from "./observability";
import { tenantKey, type TenantContext, type Tier, ToolError } from "./tenant";

export const SHARED_DATABASE = "HYPERDRIVE";

/** The Worker bindings the router uses. Hyperdrive bindings are looked up by name. */
export interface RouterEnv {
  CACHE: KVNamespace;
  HYPERDRIVE: Hyperdrive;
}

export interface Placement {
  tier: Tier;
  database: string;
}

/**
 * Open one connection, run `work` in a transaction with the company set for
 * that transaction only, commit, close. `true` in set_config makes the
 * setting end with the transaction, so a pooled connection never carries a
 * company to the next request (lesson 19.9).
 */
export async function withTransaction<T>(
  connectionString: string,
  orgId: string,
  work: (tx: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString });
  let closing = false;
  client.on("error", (error: Error & { code?: string }) => {
    // Closing the socket ourselves can fire one last error; that's not news.
    if (!closing) console.error("postgres connection error", { org: orgId, code: error.code ?? "unknown" });
  });

  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error instanceof ToolError) throw error;
    // Log the Postgres error code only: messages can quote row values
    // ("Key (email)=(...) already exists"), and logs must hold no rows.
    const code = (error as { code?: string }).code ?? "unknown";
    console.error("database error", { org: orgId, code });
    throw new Error(`The database couldn't complete this request (code ${code}). Try again in a moment.`);
  } finally {
    closing = true;
    await client.end().catch(() => {});
  }
}

/** A Hyperdrive binding's connection string, by binding name. */
export function connectionFor(env: RouterEnv, database: string): string {
  const binding = (env as unknown as Record<string, unknown>)[database] as Partial<Hyperdrive> | undefined;
  if (!binding || typeof binding.connectionString !== "string") {
    // A tenants row naming a binding this Worker doesn't have. Fail closed,
    // and never fall back to the shared database.
    throw new Error(`Your company's database (${database}) isn't available on this server. Ask Stockroom support.`);
  }
  return binding.connectionString;
}

/**
 * Where a company's data lives, from the tenants table in the shared
 * database, cached in KV for a minute under org:<orgId>:placement. A
 * company with no row is on the shared tier.
 */
export async function placementFor(env: RouterEnv, orgId: string): Promise<Placement> {
  const key = tenantKey({ orgId }, "placement");
  const cached = await env.CACHE.get<Placement>(key, "json");
  if (cached) return cached;

  const row = await withTransaction(env.HYPERDRIVE.connectionString, orgId, async (tx) => {
    const { rows } = await tx.query<{ tier: Tier; binding: string | null }>(
      "SELECT tier, binding FROM tenants WHERE org_id = $1",
      [orgId],
    );
    return rows[0];
  });
  const placement: Placement =
    row?.tier === "dedicated" && row.binding
      ? { tier: "dedicated", database: row.binding }
      : { tier: "shared", database: SHARED_DATABASE };

  // 60 seconds is KV's shortest expiry: a tier change takes up to a minute.
  await env.CACHE.put(key, JSON.stringify(placement), { expirationTtl: 60 });
  return placement;
}

/** Run a tool's queries in the caller's company, in whichever database holds it. */
export function forTenant<T>(
  ctx: Pick<TenantContext, "orgId" | "database"> & { requestId?: string },
  env: RouterEnv,
  work: (tx: Client) => Promise<T>,
): Promise<T> {
  // Step 17: a timed span around every transaction, under the request's trace ID.
  return withSpan("db.forTenant", ctx.requestId, () => withTransaction(connectionFor(env, ctx.database), ctx.orgId, work));
}

/**
 * Billing runs in the shared database whatever tier the company is on: plans,
 * each company's plan and its Stripe references are control-plane data, like
 * the tenants table. Same transaction, same company setting, same connector
 * role as forTenant, so row-level security still filters every query. A
 * webhook has no signed-in user, so it passes the company it found through
 * the narrow lookup (or a fixed label for the lookup itself).
 */
export function forShared<T>(
  orgId: string,
  env: Pick<RouterEnv, "HYPERDRIVE">,
  work: (tx: Client) => Promise<T>,
  requestId?: string,
): Promise<T> {
  return withSpan("db.forShared", requestId, () => withTransaction(env.HYPERDRIVE.connectionString, orgId, work));
}
