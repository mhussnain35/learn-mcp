/// <reference types="@cloudflare/vitest-plugin/types" />
/**
 * Proof that one company's rows stay apart from another's (book lessons
 * 19.8 to 19.12). Three layers, each catching a different bug:
 *
 * 1. The roles and policies are what we think they are (no BYPASSRLS, FORCE
 *    on, WITH CHECK set, no TRUNCATE, no SECURITY DEFINER or owner-rights views).
 * 2. The data matrix: company A tries every table and every tool against
 *    company B, and must find nothing. Catches a broken policy and a query
 *    that runs outside forTenant.
 * 3. The query check: every tool query runs once as a superuser (which skips
 *    row-level security) and once as the connector, and must return the same
 *    rows. Catches a query with no org_id in its WHERE clause, which the
 *    matrix can't see because the policy still hides B's rows.
 */
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedInventory } from "../db/seed-inventory";
import { createPurchaseOrder, getPurchaseOrder, inventoryKpis, listPurchaseOrders, listStock, listSuppliers, recordMovement } from "../src/inventory";
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

// The tables the stockroom uses (step 21), then everything that came before.
// The earlier sales tables stay in this database because the step 11 to 20
// servers share it; the catalog test below fails if any table with an org_id
// is missing from here or lacks forced row-level security.
const INVENTORY_TABLES = ["suppliers", "stock_items", "stock_movements", "purchase_orders", "po_lines"] as const;
const TENANT_TABLES = [
  ...INVENTORY_TABLES,
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
  "tenants",
  "company_settings",
  "company_playbooks",
  "imports",
  "import_rows",
  "report_runs",
  "sales_reports",
  "event_outbox",
  "event_subscriptions",
  "monthly_threshold_alerts",
  "audit_log",
  "company_plans",
  "stripe_events",
  ...(env.PGVECTOR === "yes" ? (["policy_documents", "policy_passages"] as const) : []),
];

const MARKER = "Only For B Traders"; // a supplier only company B has
const MARKER_ITEM = "itm_900";

let a: { token: string; orgId: string };
let b: { token: string; orgId: string };
let bPo: string;
let owner: Client;
let admin: Client;

async function open(connectionString: string): Promise<Client> {
  const client = new Client({ connectionString });
  client.on("error", () => {});
  await client.connect();
  return client;
}

/**
 * Run `work` as the connector role, the way the Worker does, with `orgId` set
 * for the transaction (or nothing set, for null). Always rolled back, so the
 * probes leave no rows behind.
 */
async function asConnector<T>(orgId: string | null, work: (c: Client) => Promise<T>): Promise<T> {
  const c = await open(env.HYPERDRIVE.connectionString);
  try {
    await c.query("BEGIN");
    if (orgId) await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return await work(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
}

/** Run one statement in a savepoint and return its error message, or null if it worked. */
async function attempt(c: Client, sql: string, params: unknown[] = []): Promise<string | null> {
  await c.query("SAVEPOINT probe");
  try {
    await c.query(sql, params);
    await c.query("RELEASE SAVEPOINT probe");
    return null;
  } catch (error) {
    await c.query("ROLLBACK TO SAVEPOINT probe");
    return (error as Error).message;
  }
}

beforeAll(async () => {
  const clientId = await registerClient();
  const ua = await connectNewUser(clientId, "company-a@example.com");
  const ub = await connectNewUser(clientId, "company-b@example.com");
  a = { token: ua.token, orgId: orgOf(ua.token) };
  b = { token: ub.token, orgId: orgOf(ub.token) };

  owner = await open(env.OWNER_DATABASE_URL);
  admin = await open(env.ADMIN_DATABASE_URL);

  // Both companies share most IDs (sup_001, itm_001...). B also has a supplier
  // and an item of its own, and a purchase order of its own.
  await seedInventory(owner, a.orgId, "a");
  await seedInventory(owner, b.orgId, "b");
  const po = await callTool(b.token, "create_purchase_order", { supplier_id: "sup_900", lines: [{ item_id: MARKER_ITEM, quantity: 4 }] });
  bPo = (po.structuredContent as { poId: string }).poId;
});

afterAll(async () => {
  await owner?.end();
  await admin?.end();
});

describe("the connector role", () => {
  it("can't skip row-level security or manage the database", async () => {
    const { rows } = await admin.query(
      "SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication FROM pg_roles WHERE rolname = 'stockroom_app'",
    );
    expect(rows).toEqual([{ rolsuper: false, rolbypassrls: false, rolcreaterole: false, rolcreatedb: false, rolreplication: false }]);
  });

  it("owns nothing and can't change the schema", async () => {
    const owned = await admin.query("SELECT count(*)::int AS n FROM pg_class WHERE relowner = 'stockroom_app'::regrole");
    expect(owned.rows[0].n).toBe(0);
    await asConnector(a.orgId, async (c) => {
      expect(await attempt(c, "CREATE TABLE public.sneaky (id int)")).toMatch(/permission denied/);
      expect(await attempt(c, "ALTER TABLE stock_items DISABLE ROW LEVEL SECURITY")).toMatch(/must be owner/);
      expect(await attempt(c, "DROP POLICY tenant_isolation ON stock_items")).toMatch(/must be owner/);
    });
  });

  it("can't TRUNCATE, and neither can the owner", async () => {
    for (const table of TENANT_TABLES) {
      const { rows } = await admin.query(
        "SELECT has_table_privilege('stockroom_app', $1, 'TRUNCATE') AS app, has_table_privilege('stockroom_owner', $1, 'TRUNCATE') AS owner",
        [`public.${table}`],
      );
      expect(rows[0], table).toEqual({ app: false, owner: false });
    }
  });

  it("can add stock movements but never edit or delete one, so history can't be rewritten", async () => {
    await asConnector(a.orgId, async (c) => {
      expect(await attempt(c, "UPDATE stock_movements SET qty_change = 9999")).toMatch(/permission denied/);
      expect(await attempt(c, "DELETE FROM stock_movements")).toMatch(/permission denied/);
      expect(await attempt(c, "DELETE FROM purchase_orders")).toMatch(/permission denied/);
    });
  });
});

describe("the policies", () => {
  it("force row-level security on every table that has an org_id", async () => {
    // Asked of the catalog rather than a fixed list, so a table added later
    // without RLS fails here.
    const { rows } = await admin.query<{ table: string; rls: boolean; forced: boolean }>(
      `SELECT c.relname AS table, c.relrowsecurity AS rls, c.relforcerowsecurity AS forced
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
          AND EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped)
        ORDER BY 1`,
    );
    expect(rows.map((r) => r.table).sort()).toEqual([...TENANT_TABLES].sort());
    for (const r of rows) expect(r, r.table).toMatchObject({ rls: true, forced: true });
  });

  it("check the company on both reads (USING) and writes (WITH CHECK)", async () => {
    const { rows } = await admin.query<{ table: string; cmd: string; roles: string[]; qual: string | null; with_check: string | null }>(
      "SELECT tablename AS table, cmd, roles::text[] AS roles, qual, with_check FROM pg_policies WHERE schemaname = 'public'",
    );
    for (const table of TENANT_TABLES) {
      const policies = rows.filter((p) => p.table === table);
      expect(policies.length, table).toBeGreaterThan(0);
      for (const p of policies) {
        expect(p.roles, `${table}: a policy for all roles, so the owner is covered too`).toEqual(["public"]);
        if (p.cmd !== "INSERT") expect(p.qual, `${table} USING`).toContain("current_setting('app.tenant_id'::text, true)");
        if (p.cmd === "ALL" || p.cmd === "INSERT" || p.cmd === "UPDATE") {
          expect(p.with_check, `${table} WITH CHECK`).toContain("current_setting('app.tenant_id'::text, true)");
        }
      }
    }
  });

  it("leave no side door: one narrow SECURITY DEFINER lookup (step 20) and no owner-rights views", async () => {
    const definers = await admin.query(
      `SELECT p.proname, pg_get_function_result(p.oid) AS returns, pg_get_function_arguments(p.oid) AS args,
              p.proconfig AS config, has_function_privilege('stockroom_app', p.oid, 'EXECUTE') AS app,
              has_function_privilege('public', p.oid, 'EXECUTE') AS everyone
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname IN ('public', 'staging')`,
    );
    // The Stripe webhook has no signed-in user, so it needs exactly one lookup: one Stripe ID in,
    // one company ID out, with a fixed search_path and no access for PUBLIC.
    expect(definers.rows).toEqual([
      { proname: "company_for_stripe_ref", returns: "text", args: "r text", config: ["search_path=public, pg_temp"], app: true, everyone: false },
    ]);
    const refs = await admin.query("SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class WHERE relname = 'billing_refs'");
    expect(refs.rows[0]).toEqual({ rls: true, forced: false });
    const views = await admin.query(
      `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('v', 'm') AND n.nspname IN ('public', 'staging')
          AND has_table_privilege('stockroom_app', c.oid, 'SELECT')
          AND (c.relkind = 'm' OR NOT coalesce('security_invoker=true' = ANY(c.reloptions), false))`,
    );
    expect(views.rows).toEqual([]);
  });

  it("fail closed: with no company set, the connector sees nothing and writes nothing", async () => {
    await asConnector(null, async (c) => {
      for (const table of TENANT_TABLES) {
        const { rows } = await c.query(`SELECT count(*)::int AS n FROM ${table}`);
        expect(rows[0].n, table).toBe(0);
      }
      expect(await attempt(c, "INSERT INTO suppliers (org_id, supplier_id, name) VALUES ($1, 'sup_x', 'X')", [a.orgId])).toMatch(/row-level security/);
    });
  });
});

describe("data matrix: the database", () => {
  // One valid new row per table, for company B.
  const NEW_ROW: Record<(typeof INVENTORY_TABLES)[number], [string, unknown[]]> = {
    suppliers: ["INSERT INTO suppliers (org_id, supplier_id, name) VALUES ($1, 'sup_new', 'New')", []],
    stock_items: ["INSERT INTO stock_items (org_id, item_id, sku, name, supplier_id, unit_cost) VALUES ($1, 'itm_new', 'NEW', 'New', 'sup_001', 1)", []],
    stock_movements: ["INSERT INTO stock_movements (org_id, item_id, qty_change, reason, created_by) VALUES ($1, 'itm_001', 1, 'adjustment', 'x')", []],
    purchase_orders: ["INSERT INTO purchase_orders (org_id, po_id, supplier_id, created_by) VALUES ($1, 'PO-NEW', 'sup_001', 'x')", []],
    po_lines: ["INSERT INTO po_lines (org_id, po_id, item_id, quantity, unit_cost) VALUES ($1, $2, 'itm_900', 1, 1)", []],
  };

  it.each(INVENTORY_TABLES)("company A can't read, change or add company B's %s", async (table) => {
    await asConnector(a.orgId, async (c) => {
      const seen = await c.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE org_id = $1)::int AS own FROM ${table}`, [a.orgId]);
      if (table !== "purchase_orders" && table !== "po_lines") expect(seen.rows[0].total).toBeGreaterThan(0);
      expect(seen.rows[0].own).toBe(seen.rows[0].total);
      expect((await c.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [b.orgId])).rows[0].n).toBe(0);
      if (table !== "stock_movements" && table !== "po_lines") {
        expect((await c.query(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [b.orgId])).rowCount).toBe(0);
      }
      // A row for B is refused (WITH CHECK).
      const [sql, extra] = NEW_ROW[table];
      const params = table === "po_lines" ? [b.orgId, bPo] : [b.orgId, ...extra];
      expect(await attempt(c, sql, params)).toMatch(/row-level security/);
    });
    await asConnector(b.orgId, async (c) => {
      const { rows } = await c.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n).toBeGreaterThan(0);
    });
  });
});

describe("data matrix: every tool", () => {
  const CALLS: Array<[string, Record<string, unknown>]> = [
    ["list_stock", { limit: 100 }],
    ["list_stock", { search: "only", limit: 100 }],
    ["list_stock", { supplier_id: "sup_900", limit: 100 }],
    ["list_stock", { low_only: true, limit: 100 }],
    ["list_suppliers", {}],
    ["get_inventory_kpis", {}],
    ["show_reorder_form", {}],
    ["list_purchase_orders", {}],
    ["list_purchase_orders", { status: "pending_approval" }],
  ];

  it("company B's marker is there for B (so the matrix can see a leak)", async () => {
    expect(JSON.stringify(await callTool(b.token, "list_suppliers"))).toContain(MARKER);
    expect(JSON.stringify(await callTool(b.token, "list_stock", { search: "b-only" }))).toContain(MARKER_ITEM);
  });

  it("company A sees its own data through every tool and none of B's", async () => {
    for (const [name, args] of CALLS) {
      const result = await callTool(a.token, name, args);
      const label = `${name} ${JSON.stringify(args)}`;
      expect(result.isError, label).toBeUndefined();
      expect(JSON.stringify(result), label).not.toContain(MARKER);
      expect(JSON.stringify(result), label).not.toContain(MARKER_ITEM);
      expect(JSON.stringify(result), label).not.toContain(bPo);
    }
    // Positive check: a tool that quietly lost its company would show nothing here.
    const all = await callTool(a.token, "list_stock", { limit: 1 });
    expect((all.structuredContent as { matching: number }).matching).toBe(10);
  });

  it("gives the same 'not found' for B's rows as for ones that don't exist", async () => {
    for (const [tool, theirs, nobody, args] of [
      ["get_purchase_order", bPo, "PO-2026-NOBODY00", (id: string) => ({ po_id: id })],
      ["approve_purchase_order", bPo, "PO-2026-NOBODY00", (id: string) => ({ po_id: id })],
      ["receive_purchase_order", bPo, "PO-2026-NOBODY00", (id: string) => ({ po_id: id })],
      ["record_stock_movement", MARKER_ITEM, "itm_nobody", (id: string) => ({ item_id: id, quantity_change: 1, reason: "adjustment" })],
      ["add_to_po_draft", MARKER_ITEM, "itm_nobody", (id: string) => ({ item_id: id, quantity: 1 })],
    ] as const) {
      const r1 = await callTool(a.token, tool, args(theirs));
      const r2 = await callTool(a.token, tool, args(nobody));
      expect(r1.isError, tool).toBe(true);
      expect(r1.content?.[0]?.text?.replace(theirs, "ID"), tool).toBe(r2.content?.[0]?.text?.replace(nobody, "ID"));
    }
    const po = await callTool(a.token, "create_purchase_order", { supplier_id: "sup_900", lines: [{ item_id: MARKER_ITEM, quantity: 1 }] });
    expect(po.isError).toBe(true);
    expect(po.content?.[0]?.text).toContain("Supplier not found");
  });
});

describe("query check: every tool query filters on org_id itself", () => {
  /**
   * Same function, two ways: as a superuser, where row-level security is off
   * and only the query's own WHERE clause keeps B out, and as the connector
   * with A set. They must agree.
   */
  async function bothWays<T>(work: (c: Client) => Promise<T>): Promise<{ bare: T; guarded: T }> {
    await admin.query("BEGIN");
    let bare: T;
    try {
      bare = await work(admin);
    } finally {
      await admin.query("ROLLBACK");
    }
    const guarded = await asConnector(a.orgId, work);
    return { bare, guarded };
  }

  it.each([{}, { search: "only" }, { supplierId: "sup_900" }, { lowOnly: true }])("listStock %j", async (filters) => {
    const { bare, guarded } = await bothWays((c) => listStock(c, a.orgId, { limit: 100, ...filters }));
    expect(bare).toEqual(guarded);
  });

  it("listSuppliers", async () => {
    const { bare, guarded } = await bothWays((c) => listSuppliers(c, a.orgId));
    expect(bare).toEqual(guarded);
  });

  it("inventoryKpis", async () => {
    const { bare, guarded } = await bothWays((c) => inventoryKpis(c, a.orgId));
    expect(bare).toEqual(guarded);
  });

  it.each([undefined, "pending_approval" as const])("listPurchaseOrders %s", async (status) => {
    const { bare, guarded } = await bothWays((c) => listPurchaseOrders(c, a.orgId, status, 50));
    expect(bare).toEqual(guarded);
  });

  it("getPurchaseOrder, recordMovement and createPurchaseOrder look in A only", async () => {
    await admin.query("BEGIN");
    try {
      // As the superuser, a lookup with no org_id filter would find B's rows.
      await expect(getPurchaseOrder(admin, a.orgId, bPo)).rejects.toThrow("Purchase order not found");
      await expect(recordMovement(admin, a.orgId, "u", { itemId: MARKER_ITEM, change: 1, reason: "adjustment" })).rejects.toThrow("Item not found");
      await expect(createPurchaseOrder(admin, a.orgId, "u", { supplierId: "sup_900", lines: [{ item_id: MARKER_ITEM, quantity: 1 }], notes: "", threshold: 1e9 })).rejects.toThrow("Supplier not found");
      await expect(createPurchaseOrder(admin, a.orgId, "u", { supplierId: "sup_001", lines: [{ item_id: MARKER_ITEM, quantity: 1 }], notes: "", threshold: 1e9 })).rejects.toThrow("Item not found");
    } finally {
      await admin.query("ROLLBACK");
    }
  });
});
