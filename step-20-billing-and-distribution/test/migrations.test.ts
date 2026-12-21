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
    ]);
  });

  it("kept every spreadsheet line through each normal form", async () => {
    const count = async (t: string) => Number((await db.query(`SELECT count(*) FROM ${t}`)).rows[0].count);
    const lines1nf = await count("staging.sales_1nf");
    expect(await count("staging.order_lines_2nf")).toBe(lines1nf);
    expect(Number((await db.query("SELECT count(*) FROM order_items WHERE org_id = 'org_demo'")).rows[0].count)).toBe(lines1nf);
  });

  it("enforces the rules with constraints", async () => {
    await db.query("BEGIN");
    try {
      expect(await rejects(
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ('org_demo', 'SO-2026-0001', 'prd_001', 0, 10)",
      )).toMatch(/check constraint/);
      expect(await rejects(
        "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ('org_demo', 'cus_999', 'Dup', 'orders@karachifoods.pk', 'X')",
      )).toMatch(/unique|duplicate/);
      // A row in another company can't point at org_demo's customer.
      expect(await rejects(
        "INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ('org_other', 'SO-X', 'cus_001', '2026-01-01')",
      )).toMatch(/foreign key/);
    } finally {
      await db.query("ROLLBACK");
    }
  });
});
