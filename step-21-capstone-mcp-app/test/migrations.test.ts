/// <reference types="@cloudflare/vitest-plugin/types" />
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The constraints are the design's rules, enforced by Postgres itself. These
// tests read and write as a superuser, which skips row-level security, so
// they test the constraints alone (test/rls.test.ts tests the policies).
let db: Client;

beforeAll(async () => {
  db = new Client({ connectionString: env.ADMIN_DATABASE_URL });
  db.on("error", () => {});
  await db.connect();
});

afterAll(async () => {
  await db.end();
});

async function rejects(sql: string, params: unknown[] = []): Promise<string> {
  await db.query("SAVEPOINT t");
  try {
    await db.query(sql, params);
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT t");
    return (error as Error).message;
  }
  throw new Error(`Expected this to fail: ${sql}`);
}

describe("migrations", () => {
  it("applied every migration, in order", async () => {
    const { rows } = await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name");
    expect(rows.map((r) => r.name)).toEqual([
      "0001_staging_flat_sales.sql",
      "0002_first_normal_form.sql",
      "0003_second_normal_form.sql",
      "0004_third_normal_form.sql",
      "0005_connector_role.sql",
      "0006_row_level_security.sql",
      "0007_tenants_and_settings.sql",
      // The pgvector ones need a Postgres that has it (test/global-setup.ts).
      ...(env.PGVECTOR === "yes" ? ["0008_semantic_search.sql", "0009_vector_indexes.sql"] : []),
      "0010_company_playbooks.sql",
      "0011_order_imports.sql",
      "0012_sales_reports.sql",
      "0013_task_progress.sql",
      "0014_events.sql",
      "0015_audit_log.sql",
      "0016_billing.sql",
      "0017_inventory.sql",
    ]);
  });

  it("enforces the stockroom's rules with constraints", async () => {
    await db.query("BEGIN");
    try {
      await db.query("INSERT INTO suppliers (org_id, supplier_id, name) VALUES ('org_t', 'sup_1', 'Supplier One')");
      await db.query("INSERT INTO stock_items (org_id, item_id, sku, name, supplier_id, unit_cost) VALUES ('org_t', 'itm_1', 'SKU-1', 'Item', 'sup_1', 5)");
      // A zero change, a bad reason and a bad SKU are refused.
      expect(await rejects("INSERT INTO stock_movements (org_id, item_id, qty_change, reason, created_by) VALUES ('org_t', 'itm_1', 0, 'adjustment', 'u')")).toMatch(/check constraint/);
      expect(await rejects("INSERT INTO stock_movements (org_id, item_id, qty_change, reason, created_by) VALUES ('org_t', 'itm_1', 1, 'theft', 'u')")).toMatch(/check constraint/);
      expect(await rejects("INSERT INTO stock_items (org_id, item_id, sku, name, supplier_id, unit_cost) VALUES ('org_t', 'itm_2', 'bad sku!', 'X', 'sup_1', 1)")).toMatch(/check constraint/);
      // Two items can't share a SKU in one company.
      expect(await rejects("INSERT INTO stock_items (org_id, item_id, sku, name, supplier_id, unit_cost) VALUES ('org_t', 'itm_3', 'SKU-1', 'Dup', 'sup_1', 1)")).toMatch(/unique|duplicate/);
      // A row in another company can't point at org_t's supplier or item.
      expect(await rejects("INSERT INTO stock_items (org_id, item_id, sku, name, supplier_id, unit_cost) VALUES ('org_other', 'itm_9', 'S9', 'X', 'sup_1', 1)")).toMatch(/foreign key/);
      expect(await rejects("INSERT INTO stock_movements (org_id, item_id, qty_change, reason, created_by) VALUES ('org_other', 'itm_1', 1, 'receipt', 'u')")).toMatch(/foreign key/);
      // An order has a known status, and a line a positive quantity.
      expect(await rejects("INSERT INTO purchase_orders (org_id, po_id, supplier_id, status, created_by) VALUES ('org_t', 'PO-1', 'sup_1', 'shipped', 'u')")).toMatch(/check constraint/);
      await db.query("INSERT INTO purchase_orders (org_id, po_id, supplier_id, created_by) VALUES ('org_t', 'PO-1', 'sup_1', 'u')");
      expect(await rejects("INSERT INTO po_lines (org_id, po_id, item_id, quantity, unit_cost) VALUES ('org_t', 'PO-1', 'itm_1', 0, 5)")).toMatch(/check constraint/);
    } finally {
      await db.query("ROLLBACK");
    }
  });
});
