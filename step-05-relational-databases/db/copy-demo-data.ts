/**
 * Copies the demo company's sales data into another company, so a real
 * signed-in account has data to ask about. Safe to run twice: rows that are
 * already there are left alone.
 */
import type { Client } from "pg";

export const DEMO_ORG = "org_demo";
const TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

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
      const { rows } = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = $1 AND column_name <> 'org_id'
          ORDER BY ordinal_position`,
        [table],
      );
      const cols = rows.map((r) => `"${r.column_name}"`).join(", ");
      await client.query(
        `INSERT INTO ${table} (org_id, ${cols})
         SELECT $1, ${cols} FROM ${table} WHERE org_id = $2
         ON CONFLICT DO NOTHING`,
        [orgId, DEMO_ORG],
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
