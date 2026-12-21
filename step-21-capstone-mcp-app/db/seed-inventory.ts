/**
 * Seeds one company with sample inventory data, so a signed-in account has
 * something to ask about. Safe to run twice (rows already there are left alone).
 * Row-level security is forced, for the owner too, so the company is set the
 * way the Worker sets it: set_config inside the transaction.
 *
 * variant "a" and "b" differ on purpose (b has a supplier and an item that
 * only it has), so a cross-company test can tell the two apart.
 */
import type { Client } from "pg";

export function assertCompanyId(orgId: string): void {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(orgId) || /^[A-Z_]+$/.test(orgId)) throw new Error(`Not a valid company ID: ${orgId}`);
}

const SUPPLIERS = [
  ["sup_001", "Karachi Packaging Co", "orders@karachi-packaging.example", 5, "Net 30. Minimum order PKR 20,000."],
  ["sup_002", "Lahore Tools Wholesale", "sales@lahore-tools.example", 10, "Net 15. Free delivery over PKR 60,000."],
  ["sup_003", "Faisalabad Textiles", "trade@fsd-textiles.example", 14, "Prepaid. Returns within 7 days if unopened."],
] as const;

// [id, sku, name, supplier, cost, reorder level, reorder qty, stock on hand]
const ITEMS = [
  ["itm_001", "BOX-S", "Shipping box small", "sup_001", 45, 200, 500, 640],
  ["itm_002", "BOX-M", "Shipping box medium", "sup_001", 70, 150, 400, 90],
  ["itm_003", "BOX-L", "Shipping box large", "sup_001", 110, 100, 300, 0],
  ["itm_004", "TAPE", "Packing tape roll", "sup_001", 160, 60, 240, 75],
  ["itm_005", "DRILL", "Cordless drill 18V", "sup_002", 14500, 5, 10, 3],
  ["itm_006", "BITSET", "Drill bit set 40pc", "sup_002", 1800, 12, 24, 30],
  ["itm_007", "HAMMER", "Claw hammer 16oz", "sup_002", 950, 10, 20, 8],
  ["itm_008", "GLOVES", "Work gloves pair", "sup_002", 320, 40, 100, 120],
  ["itm_009", "TSHIRT", "Cotton t-shirt plain", "sup_003", 650, 80, 200, 45],
  ["itm_010", "APRON", "Canvas apron", "sup_003", 1200, 20, 50, 26],
] as const;

const SELLS_B = ["itm_005", "itm_006"]; // company b does not stock these under the same cost

export async function seedInventory(client: Client, orgId: string, variant: "a" | "b" = "a"): Promise<{ suppliers: number; items: number }> {
  assertCompanyId(orgId);
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    for (const [id, name, email, lead, terms] of SUPPLIERS) {
      await client.query(
        "INSERT INTO suppliers (org_id, supplier_id, name, email, lead_time_days, terms) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
        [orgId, id, name, email, lead, terms],
      );
    }
    if (variant === "b") {
      await client.query(
        "INSERT INTO suppliers (org_id, supplier_id, name, email, lead_time_days, terms) VALUES ($1,'sup_900','Only For B Traders','b@example.test',3,'B only') ON CONFLICT DO NOTHING",
        [orgId],
      );
      await client.query(
        "INSERT INTO stock_items (org_id, item_id, sku, name, supplier_id, unit_cost, reorder_level, reorder_qty) VALUES ($1,'itm_900','B-ONLY','B-only widget','sup_900',10,5,20) ON CONFLICT DO NOTHING",
        [orgId],
      );
      await client.query("INSERT INTO stock_movements (org_id, item_id, qty_change, reason, created_by, note) SELECT $1,'itm_900',50,'adjustment','seed','Opening count' WHERE NOT EXISTS (SELECT 1 FROM stock_movements WHERE org_id = $1 AND item_id = 'itm_900')", [orgId]);
    }
    for (const [id, sku, name, supplier, cost, level, qty, stock] of ITEMS) {
      const cost2 = variant === "b" && SELLS_B.includes(id) ? cost + 500 : cost;
      await client.query(
        "INSERT INTO stock_items (org_id, item_id, sku, name, supplier_id, unit_cost, reorder_level, reorder_qty) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
        [orgId, id, sku, name, supplier, cost2, level, qty],
      );
      if (stock > 0) {
        await client.query(
          "INSERT INTO stock_movements (org_id, item_id, qty_change, reason, created_by, note) SELECT $1,$2,$3,'adjustment','seed','Opening count' WHERE NOT EXISTS (SELECT 1 FROM stock_movements WHERE org_id = $1 AND item_id = $2)",
          [orgId, id, stock],
        );
      }
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }
  return { suppliers: SUPPLIERS.length + (variant === "b" ? 1 : 0), items: ITEMS.length + (variant === "b" ? 1 : 0) };
}
