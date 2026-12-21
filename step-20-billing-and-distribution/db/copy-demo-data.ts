/**
 * Copies the demo company's sales data into another company, so a real
 * signed-in account has data to ask about. Safe to run twice: rows that are
 * already there are left alone.
 *
 * Row-level security is forced on these tables, for the owner too, so this
 * script sets the company the same way the Worker does: set_config inside
 * the transaction. It reads with the demo company set, then writes with the
 * target company set. One INSERT ... SELECT can't do both, because a policy
 * sees one company at a time.
 */
import type { Client } from "pg";

export const DEMO_ORG = "org_demo";
const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

async function setCompany(client: Client, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

export async function copyDemoData(client: Client, orgId: string): Promise<Record<string, number>> {
  // Better Auth company IDs are mixed-case letters and digits, like
  // "uxbDwuovZ06v9cDAQXkQLqLyACP4DoC8". All-caps words are a placeholder
  // that wasn't replaced, so refuse them.
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(orgId) || orgId === DEMO_ORG || /^[A-Z_]+$/.test(orgId)) {
    throw new Error(`Not a valid company ID: ${orgId}`);
  }
  const counts: Record<string, number> = {};
  await client.query("BEGIN");
  try {
    // Parents before children, so every foreign key finds its row.
    for (const table of TABLES) {
      await setCompany(client, DEMO_ORG);
      const { rows } = await client.query<{ rows: Array<Record<string, unknown>> }>(
        `SELECT coalesce(json_agg(t), '[]'::json) AS rows FROM ${table} t WHERE org_id = $1`,
        [DEMO_ORG],
      );
      const copies = rows[0].rows.map((row) => ({ ...row, org_id: orgId }));

      await setCompany(client, orgId);
      await client.query(
        `INSERT INTO ${table} SELECT * FROM jsonb_populate_recordset(NULL::${table}, $1::jsonb) ON CONFLICT DO NOTHING`,
        [JSON.stringify(copies)],
      );
      // Count what the company now holds, rather than trusting each
      // driver to report affected rows the same way.
      const { rows: counted } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`,
        [orgId],
      );
      counts[table] = counted[0].n;
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  return counts;
}
