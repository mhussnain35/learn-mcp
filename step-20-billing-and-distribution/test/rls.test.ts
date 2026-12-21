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
import { copyDemoData } from "../db/copy-demo-data";
import { compareDesigns, COMPARISONS, type ComparisonName } from "../src/compare";
import { testEmbed } from "../src/ai";
import { createOrder, GROUPINGS, listOrders, salesSummary } from "../src/orders";
import { nearestPassages, nearestProducts, vectorLiteral } from "../src/policies";
import { answerQuestion, latestYear, QUESTIONS, type QuestionName } from "../src/sales";
import { BUSINESS_TABLES } from "../src/schema";

// Every table that holds company rows: the five sales tables plus the
// control-plane and settings tables from migration 0007, and the policy
// tables from 0008 (when the test Postgres has pgvector).
const TENANT_TABLES = [
  ...BUSINESS_TABLES,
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
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

const MARKER = "B-Only Wholesale"; // a customer only company B has
const MARKER_ORDER = "SO-BONLY-0001";

let a: { token: string; orgId: string };
let b: { token: string; orgId: string };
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

  // Both companies get the demo data, so they share every ID (cus_001,
  // prd_001, SO-2026-0001...). B also gets a customer and order of its own.
  await copyDemoData(owner, a.orgId);
  await copyDemoData(owner, b.orgId);
  await owner.query("BEGIN");
  await owner.query("SELECT set_config('app.tenant_id', $1, true)", [b.orgId]);
  await owner.query(
    "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 'cus_bonly', $2, 'b-only@example.pk', 'Sukkur')",
    [b.orgId, MARKER],
  );
  await owner.query("INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, 'cus_bonly', '2026-12-11')", [b.orgId, MARKER_ORDER]);
  await owner.query(
    "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, 'prd_001', 7, 99)",
    [b.orgId, MARKER_ORDER],
  );
  await owner.query("COMMIT");

  // Passages for both companies, and product embeddings, so the vector
  // queries below have rows of B's to (not) find.
  if (env.PGVECTOR === "yes") {
    for (const [orgId, text] of [[a.orgId, "Returns within 14 days"], [b.orgId, "Returns within 30 days B only"]] as const) {
      await owner.query("BEGIN");
      await owner.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      await owner.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'returns', 'Returns')", [orgId]);
      await owner.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, 'returns', 1, $2, $3::vector)", [orgId, text, vectorLiteral(testEmbed(text))]);
      await owner.query("UPDATE products SET description_embedding = $2::vector WHERE org_id = $1", [orgId, vectorLiteral(testEmbed("oil for frying"))]);
      await owner.query("COMMIT");
    }
  }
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
    const owned = await admin.query(
      "SELECT count(*)::int AS n FROM pg_class WHERE relowner = 'stockroom_app'::regrole",
    );
    expect(owned.rows[0].n).toBe(0);

    await asConnector(a.orgId, async (c) => {
      expect(await attempt(c, "CREATE TABLE public.sneaky (id int)")).toMatch(/permission denied/);
      expect(await attempt(c, "ALTER TABLE orders DISABLE ROW LEVEL SECURITY")).toMatch(/must be owner/);
      expect(await attempt(c, "DROP POLICY tenant_isolation ON orders")).toMatch(/must be owner/);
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
    // The webhook has no signed-in user, so it needs exactly one lookup: one Stripe ID in,
    // one company ID out, with a fixed search_path and no access for PUBLIC.
    expect(definers.rows).toEqual([
      { proname: "company_for_stripe_ref", returns: "text", args: "r text", config: ["search_path=public, pg_temp"], app: true, everyone: false },
    ]);
    // The table it reads is filtered for the connector (RLS on, not forced, owner-only bypass).
    const refs = await admin.query("SELECT relrowsecurity AS rls, relforcerowsecurity AS forced FROM pg_class WHERE relname = 'billing_refs'");
    expect(refs.rows[0]).toEqual({ rls: true, forced: false });

    // A view runs with its owner's rights unless it is security_invoker, and a
    // materialized view is a copy with no policies at all.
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
      expect(await attempt(c, "INSERT INTO categories (org_id, category_id, name, gst_rate) VALUES ($1, 'cat_x', 'X', 0)", [a.orgId]))
        .toMatch(/row-level security/);
    });
  });
});

describe("data matrix: the database", () => {
  // One valid new row per table, for company B.
  const NEW_ROW: Record<(typeof BUSINESS_TABLES)[number], [string, unknown[]]> = {
    customers: ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 'cus_new', 'New', 'new@x.pk', 'X')", []],
    categories: ["INSERT INTO categories (org_id, category_id, name, gst_rate) VALUES ($1, 'cat_new', 'New', 0)", []],
    products: ["INSERT INTO products (org_id, product_id, category_id, name, list_price) VALUES ($1, 'prd_new', 'cat_001', 'New', 1)", []],
    orders: ["INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, 'SO-NEW', 'cus_001', '2026-12-11')", []],
    order_items: ["INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, 'prd_002', 1, 1)", [MARKER_ORDER]],
  };

  it.each(BUSINESS_TABLES)("company A can't read, change or add company B's %s", async (table) => {
    await asConnector(a.orgId, async (c) => {
      // Read: every row it sees is its own, and none of B's, even when asked for by name.
      const seen = await c.query(`SELECT count(*)::int AS total, count(*) FILTER (WHERE org_id = $1)::int AS own FROM ${table}`, [a.orgId]);
      expect(seen.rows[0].total).toBeGreaterThan(0);
      expect(seen.rows[0].own).toBe(seen.rows[0].total);
      const asked = await c.query(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [b.orgId]);
      expect(asked.rows[0].n).toBe(0);

      // Change and delete: B's rows aren't there to touch.
      expect((await c.query(`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, [b.orgId])).rowCount).toBe(0);
      expect((await c.query(`DELETE FROM ${table} WHERE org_id = $1`, [b.orgId])).rowCount).toBe(0);

      // Write: a row for B is refused (WITH CHECK)...
      const [sql, extra] = NEW_ROW[table];
      expect(await attempt(c, sql, [b.orgId, ...extra])).toMatch(/row-level security/);
      // ...and so is moving one of A's rows over to B.
      expect(await attempt(c, `UPDATE ${table} SET org_id = $1 WHERE ctid = (SELECT ctid FROM ${table} LIMIT 1)`, [b.orgId]))
        .toMatch(/row-level security/);
    });

    // And B's rows are all still there.
    await asConnector(b.orgId, async (c) => {
      const { rows } = await c.query(`SELECT count(*)::int AS n FROM ${table}`);
      expect(rows[0].n).toBeGreaterThan(0);
    });
  });
});

describe("data matrix: every tool", () => {
  // Every tool, with arguments that reach every query it can run.
  const CALLS: Array<[string, Record<string, unknown>]> = [
    ["describe_schema", {}],
    ...Object.keys(QUESTIONS).map((question): [string, Record<string, unknown>] => ["answer_business_question", { question, limit: 50 }]),
    ...Object.keys(COMPARISONS).map((comparison): [string, Record<string, unknown>] => ["compare_designs", { comparison }]),
    ["list_orders", { limit: 50 }],
    ["list_orders", { customer: "b-only", limit: 50 }],
    ["list_orders", { customer: "cus_bonly", limit: 50 }],
    ["list_orders", { from: "2026-12-11", to: "2026-12-11", limit: 50 }],
    ...GROUPINGS.map((group_by): [string, Record<string, unknown>] => ["get_sales_summary", { group_by, limit: 50 }]),
  ];

  it("company B's marker is there for B (so the matrix can see a leak)", async () => {
    const result = await callTool(b.token, "list_orders", { customer: "cus_bonly" });
    expect(JSON.stringify(result)).toContain(MARKER);
  });

  it("company A sees its own data through every tool and none of B's", async () => {
    for (const [name, args] of CALLS) {
      const result = await callTool(a.token, name, args);
      const label = `${name} ${JSON.stringify(args)}`;
      expect(result.isError, label).toBeUndefined();
      expect(JSON.stringify(result), label).not.toContain(MARKER);
      expect(JSON.stringify(result), label).not.toContain(MARKER_ORDER);
    }
    // Positive check: a tool that quietly lost its company (a query outside
    // forTenant sees no rows) would fail here rather than look "safe".
    const all = await callTool(a.token, "list_orders", { limit: 1 });
    expect((all.structuredContent as { matching: { orders: number } }).matching.orders).toBe(167);
  });

  it("gives the same 'not found' for B's customer as for one that doesn't exist", async () => {
    const items = [{ product_id: "prd_001", quantity: 1 }];
    const theirs = await callTool(a.token, "create_order", { customer_id: "cus_bonly", items });
    const nobody = await callTool(a.token, "create_order", { customer_id: "cus_nobody", items });
    expect(theirs.isError).toBe(true);
    expect(theirs.content?.[0]?.text?.replace("cus_bonly", "ID")).toBe(nobody.content?.[0]?.text?.replace("cus_nobody", "ID"));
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

  const sorted = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();

  it.each(Object.keys(QUESTIONS) as QuestionName[])("answer_business_question: %s", async (q) => {
    const { bare, guarded } = await bothWays((c) => answerQuestion(c, a.orgId, q, 2026, 50));
    expect(sorted(bare)).toEqual(sorted(guarded));
  });

  it("latestYear", async () => {
    const { bare, guarded } = await bothWays((c) => latestYear(c, a.orgId));
    expect(bare).toEqual(guarded);
  });

  it.each(Object.keys(COMPARISONS) as ComparisonName[])("compare_designs: %s", async (which) => {
    const { bare, guarded } = await bothWays((c) => compareDesigns(c, a.orgId, which));
    expect(sorted(bare.normalized)).toEqual(sorted(guarded.normalized));
  });

  it.each([{}, { customer: "cus_bonly" }, { product: "prd_001" }, { from: "2026-12-11" }])("list_orders %j", async (filters) => {
    const { bare, guarded } = await bothWays((c) => listOrders(c, a.orgId, { limit: 50, ...filters }));
    expect(bare).toEqual(guarded);
  });

  it.each(GROUPINGS)("get_sales_summary by %s", async (groupBy) => {
    const { bare, guarded } = await bothWays((c) => salesSummary(c, a.orgId, groupBy, {}, 50));
    expect(sorted(bare)).toEqual(sorted(guarded));
  });

  it.skipIf(env.PGVECTOR !== "yes")("search_sales_policy and find_products", async () => {
    const query = testEmbed("returns within 30 days");
    const passages = await bothWays((c) => nearestPassages(c, a.orgId, query, 10));
    expect(passages.bare).toEqual(passages.guarded);
    expect(passages.bare.map((p) => p.text)).toEqual(["Returns within 14 days"]); // never B's "30 days B only"
    const products = await bothWays((c) => nearestProducts(c, a.orgId, query, 50, -1));
    expect(sorted(products.bare)).toEqual(sorted(products.guarded));
  });

  it("create_order looks up customers and products in A only", async () => {
    // As the superuser, a lookup with no org_id filter would find B's customer.
    await admin.query("BEGIN");
    try {
      await expect(
        createOrder(admin, a.orgId, { customer_id: "cus_bonly", order_date: "2026-12-11", items: [{ product_id: "prd_001", quantity: 1 }] }),
      ).rejects.toThrow("Customer not found");
    } finally {
      await admin.query("ROLLBACK");
    }
  });
});
