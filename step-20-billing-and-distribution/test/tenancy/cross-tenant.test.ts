/// <reference types="@cloudflare/vitest-plugin/types" />
/**
 * The cross-tenant suite (step 7): two companies, one on each tier, and
 * every way we could think of for one to reach the other. Each attempt must
 * fail. Results are recorded in TENANCY.md.
 *
 * - Company A: shared tier (shared tables behind HYPERDRIVE).
 * - Company B: dedicated tier (its own database behind HYPERDRIVE_ENTERPRISE).
 * - M: invited into A as a member, later promoted, demoted and removed.
 */
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../../db/copy-demo-data";
import { BASE, callMcp, callTool, connectNewUser, getAccessToken, orgOf, registerClient, signUp } from "../helpers";

const A_ONLY = "A-Only Traders";
const B_ONLY = "B-Only Enterprise";

let clientId: string;
let a: { token: string; cookie: string; orgId: string };
let b: { token: string; cookie: string; orgId: string };
let m: { token: string; cookie: string };
let shared: Client;
let dedicated: Client;

async function open(connectionString: string): Promise<Client> {
  const c = new Client({ connectionString });
  c.on("error", () => {});
  await c.connect();
  return c;
}

/** Run statements as `owner` with the company set, in one transaction. */
async function asCompany(owner: Client, orgId: string, work: () => Promise<unknown>) {
  await owner.query("BEGIN");
  await owner.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await work();
  await owner.query("COMMIT");
}

async function addMarker(owner: Client, orgId: string, name: string, id: string) {
  await asCompany(owner, orgId, async () => {
    await owner.query("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, 'Multan')", [orgId, id, name, `${id}@example.pk`]);
    await owner.query("INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, '2026-12-11')", [orgId, `SO-${id}`, id]);
    await owner.query("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, 'prd_001', 3, 50)", [orgId, `SO-${id}`]);
  });
}

/** A tool's whole result as one string, to search for the other company's data. */
async function seen(token: string, name: string, args: Record<string, unknown> = {}): Promise<string> {
  return JSON.stringify(await callTool(token, name, args));
}

beforeAll(async () => {
  clientId = await registerClient();
  const ua = await connectNewUser(clientId, "tenant-a@example.com");
  const ub = await connectNewUser(clientId, "tenant-b@example.com");
  a = { ...ua, orgId: orgOf(ua.token) };
  b = { ...ub, orgId: orgOf(ub.token) };

  shared = await open(env.OWNER_DATABASE_URL);
  dedicated = await open(env.DEDICATED_OWNER_DATABASE_URL);

  // A on the shared tier; B on the dedicated tier, with its data only in its
  // own database. The tier is set before B's first MCP call, so nothing old
  // is cached.
  await copyDemoData(shared, a.orgId);
  await addMarker(shared, a.orgId, A_ONLY, "cus_aonly");
  await asCompany(shared, b.orgId, () =>
    shared.query("INSERT INTO tenants (org_id, tier, binding) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [b.orgId]),
  );
  await copyDemoData(dedicated, b.orgId);
  await addMarker(dedicated, b.orgId, B_ONLY, "cus_bonly");
});

afterAll(async () => {
  await shared?.end();
  await dedicated?.end();
});

describe("each company's data lives where its tier says", () => {
  it("B's rows are only in the dedicated database, A's only in the shared one", async () => {
    const admin = await open(env.ADMIN_DATABASE_URL);
    const dedicatedAdmin = await open(env.DEDICATED_ADMIN_DATABASE_URL);
    try {
      const count = async (c: Client, org: string) =>
        Number((await c.query("SELECT count(*) FROM orders WHERE org_id = $1", [org])).rows[0].count);
      expect(await count(admin, b.orgId)).toBe(0);
      expect(await count(dedicatedAdmin, a.orgId)).toBe(0);
      expect(await count(dedicatedAdmin, b.orgId)).toBe(168);
    } finally {
      await admin.end();
      await dedicatedAdmin.end();
    }
  });

  it("the same tools serve both tiers, each from its own database", async () => {
    expect(await seen(a.token, "list_orders", { customer: "cus_aonly" })).toContain(A_ONLY);
    expect(await seen(b.token, "list_orders", { customer: "cus_bonly" })).toContain(B_ONLY);
    // A brand-new order on the dedicated tier goes into the dedicated database.
    const created = await callTool(b.token, "create_order", { customer_id: "cus_bonly", items: [{ product_id: "prd_002", quantity: 1 }] });
    expect(created.isError, created.content?.[0]?.text).toBeUndefined();
    const id = (created.structuredContent as { orderId: string }).orderId;
    const inDedicated = await dedicated.query("SELECT 1 FROM orders WHERE order_id = $1", [id]);
    expect(inDedicated.rowCount).toBe(0); // the owner sees nothing without the company set...
    await dedicated.query("BEGIN");
    await dedicated.query("SELECT set_config('app.tenant_id', $1, true)", [b.orgId]);
    expect((await dedicated.query("SELECT 1 FROM orders WHERE order_id = $1", [id])).rowCount).toBe(1); // ...and finds it with it
    await dedicated.query("COMMIT");
  });
});

describe("guessed IDs reach nothing", () => {
  it("A can't list or order for B's customer, and B can't for A's", async () => {
    for (const [token, theirs] of [[a.token, "cus_bonly"], [b.token, "cus_aonly"]] as const) {
      const listed = await callTool(token, "list_orders", { customer: theirs });
      expect((listed.structuredContent as { matching: { orders: number } }).matching.orders).toBe(0);

      const items = [{ product_id: "prd_001", quantity: 1 }];
      const theirsResult = await callTool(token, "create_order", { customer_id: theirs, items });
      const nobody = await callTool(token, "create_order", { customer_id: "cus_nobody", items });
      expect(theirsResult.isError).toBe(true);
      // Same message for "someone else's" and "doesn't exist".
      expect(theirsResult.content?.[0]?.text?.replace(theirs, "ID")).toBe(nobody.content?.[0]?.text?.replace("cus_nobody", "ID"));
    }
  });

  it("a guessed order ID as a filter finds nothing", async () => {
    const listed = await callTool(a.token, "list_orders", { customer: "SO-cus_bonly" });
    expect((listed.structuredContent as { matching: { orders: number } }).matching.orders).toBe(0);
  });

  it("no tool shows A anything of B's", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["list_orders", { limit: 50 }],
      ["get_sales_summary", { group_by: "customer", limit: 50 }],
      ["answer_business_question", { question: "top_customers", limit: 50 }],
      ["compare_designs", { comparison: "customer_names" }],
      ["list_my_companies", {}],
      ["list_company_members", {}],
      ["add_policy_document", { document_id: "sneaky", title: "Sneaky", text: "1. A member wrote this." }],
      ["get_company_settings", {}],
    ];
    for (const [name, args] of calls) {
      const text = await seen(a.token, name, args);
      expect(text, name).not.toContain(B_ONLY);
      expect(text, name).not.toContain(b.orgId);
    }
  });
});

describe("resources and prompts", () => {
  it("the server offers only its six fixed widget screens, so there is no data URI to guess", async () => {
    const { body: prompts } = await callMcp(a.token, "prompts/list");
    expect(prompts.result?.prompts ?? [], "prompts/list").toEqual([]);
    // The only template is the skills one: skill://{path}, answered per company.
    const { body: templates } = await callMcp(a.token, "resources/templates/list");
    const listedTemplates = (templates.result?.resourceTemplates ?? []) as Array<{ uriTemplate: string }>;
    expect(listedTemplates.every((t) => t.uriTemplate.startsWith("skill://")), JSON.stringify(listedTemplates)).toBe(true);
    const { body: listedResources } = await callMcp(a.token, "resources/list");
    const uris = (listedResources.result?.resources ?? []).map((r: { uri: string }) => r.uri).sort();
    expect(uris).toEqual(["ui://stockroom/kpi-card.html", "ui://stockroom/order-form.html", "ui://stockroom/orders-table.html", "ui://stockroom/plan-card.html", "ui://stockroom/sales-chart.html", "ui://stockroom/task-status.html"]);
    const { body } = await callMcp(a.token, "resources/read", { uri: `stockroom://org/${b.orgId}/orders` });
    expect(body.error ?? body.result?.isError, "reading a made-up URI for B").toBeTruthy();
    expect(JSON.stringify(body)).not.toContain(B_ONLY);
  });
});

describe("KV keys are per company", () => {
  it("A's settings change doesn't touch B's, and each lands under its own key", async () => {
    const updated = await callTool(a.token, "update_company_settings", { currency: "USD", sales_threshold: 5000 });
    expect(updated.isError, updated.content?.[0]?.text).toBeUndefined();

    // The cache was cleared on update, so A reads its new values.
    expect(await callTool(a.token, "get_company_settings")).toMatchObject({ structuredContent: { currency: "USD", sales_threshold: 5000 } });
    // B still has the defaults.
    expect(await callTool(b.token, "get_company_settings")).toMatchObject({ structuredContent: { currency: "PKR", sales_threshold: 100000 } });

    const keys = (await env.CACHE.list()).keys.map((k) => k.name);
    expect(keys).toContain(`org:${a.orgId}:settings`);
    expect(keys).toContain(`org:${b.orgId}:settings`);
    for (const key of keys) expect(key).toMatch(/^org:[A-Za-z0-9_-]+:/);
    expect(await env.CACHE.get(`org:${b.orgId}:settings`, "json")).toMatchObject({ currency: "PKR" });

    // A's own threshold now marks its large orders; B's rule is untouched.
    const page = await callTool(a.token, "list_orders", { limit: 50 });
    const orders = (page.structuredContent as { orders: Array<{ total: number; large: boolean }> }).orders;
    for (const o of orders) expect(o.large).toBe(o.total >= 5000);
  });

  it("A's settings live in the shared database and B's in its own", async () => {
    const admin = await open(env.ADMIN_DATABASE_URL);
    const dedicatedAdmin = await open(env.DEDICATED_ADMIN_DATABASE_URL);
    try {
      expect((await admin.query("SELECT org_id FROM company_settings")).rows.map((r) => r.org_id)).toEqual([a.orgId]);
      expect((await dedicatedAdmin.query("SELECT org_id FROM company_settings")).rows).toEqual([]);
    } finally {
      await admin.end();
      await dedicatedAdmin.end();
    }
  });
});

describe("a query with its WHERE clause removed", () => {
  it("still sees only the company set for the transaction, in either database", async () => {
    for (const url of [env.HYPERDRIVE.connectionString, env.HYPERDRIVE_ENTERPRISE.connectionString]) {
      const c = await open(url);
      try {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [a.orgId]);
        // No WHERE at all: row-level security is the only thing filtering.
        const { rows } = await c.query<{ org_id: string; name: string }>(
          "SELECT DISTINCT o.org_id, cu.name FROM orders o JOIN customers cu USING (org_id, customer_id)",
        );
        for (const r of rows) expect(r.org_id).toBe(a.orgId);
        expect(rows.map((r) => r.name)).not.toContain(B_ONLY);
        await c.query("ROLLBACK");
      } finally {
        await c.end();
      }
    }
  });
});

describe("the company comes only from the token", () => {
  it("a tool argument naming another company is ignored", async () => {
    const listed = await callTool(a.token, "list_orders", { org_id: b.orgId, orgId: b.orgId, limit: 50 });
    expect(JSON.stringify(listed)).not.toContain(B_ONLY);
    const settings = await callTool(a.token, "get_company_settings", { org_id: b.orgId });
    expect(settings.structuredContent).toMatchObject({ currency: "USD" }); // A's, not B's
  });

  it("A can't switch its session to B, and a token speaks for one company", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/organization/set-active`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", cookie: a.cookie, origin: BASE },
      body: JSON.stringify({ organizationId: b.orgId }),
    });
    expect(res.status).toBeGreaterThanOrEqual(400);

    const companies = (await callTool(a.token, "list_my_companies")).structuredContent as { companies: Array<{ companyId: string; current: boolean }> };
    expect(companies.companies.map((c) => c.companyId)).toEqual([a.orgId]);
    expect(companies.companies[0].current).toBe(true);
  });

  it("a tampered token is refused", async () => {
    const [h, p, s] = a.token.split(".");
    const claims = JSON.parse(atob(p.replace(/-/g, "+").replace(/_/g, "/")));
    const forged = btoa(JSON.stringify({ ...claims, org_id: b.orgId })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const { status } = await callMcp(`${h}.${forged}.${s}`, "tools/list");
    expect(status).toBe(401);
  });
});

describe("a company's life: invite, roles, removal", () => {
  let invitationId: string;

  it("only an admin can invite, and the link is for one verified email", async () => {
    const invited = await callTool(a.token, "invite_member", { email: "member-m@example.com" });
    expect(invited.isError, invited.content?.[0]?.text).toBeUndefined();
    const out = invited.structuredContent as { invitationId: string; acceptUrl: string; alreadyInvited: boolean };
    invitationId = out.invitationId;
    expect(out.acceptUrl).toContain(`/accept-invitation?id=${invitationId}`);
    // Asking again hands back the same open invitation.
    const again = await callTool(a.token, "invite_member", { email: "MEMBER-M@example.com" });
    expect(again.structuredContent).toMatchObject({ invitationId, alreadyInvited: true });

    // Someone else signed in can't take M's invitation...
    const accept = (cookie: string) =>
      SELF.fetch(`${BASE}/api/auth/organization/accept-invitation`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json", cookie, origin: BASE },
        body: JSON.stringify({ invitationId }),
      });
    expect((await accept(b.cookie)).status).toBeGreaterThanOrEqual(400);

    // ...and nor can M until their email is verified (the server sends no email).
    const cookie = await signUp("member-m@example.com", "Member M");
    expect((await accept(cookie)).status).toBeGreaterThanOrEqual(400);
    await env.AUTH_DB.prepare(`UPDATE "user" SET "emailVerified" = 1 WHERE "email" = ?`).bind("member-m@example.com").run();
    const ok = await accept(cookie);
    expect(ok.status, await ok.clone().text()).toBe(200);

    // M now belongs to two companies and picks A when connecting.
    const token = await getAccessToken(clientId, cookie, (orgIds) => {
      expect(orgIds).toContain(a.orgId);
      return a.orgId;
    });
    expect(orgOf(token)).toBe(a.orgId);
    m = { token, cookie };
  });

  it("a member reads A's data but gets 403-style errors from admin tools", async () => {
    const listed = await callTool(m.token, "list_orders", { limit: 1 });
    expect((listed.structuredContent as { matching: { orders: number } }).matching.orders).toBeGreaterThan(167);
    for (const [name, args] of [
      ["update_company_settings", { currency: "PKR" }],
      ["update_company_playbook", { sales_targets: "A member wrote this." }],
      ["invite_member", { email: "x@example.com" }],
      ["remove_member", { email: "tenant-a@example.com" }],
      ["list_company_members", {}],
    ] as const) {
      const result = await callTool(m.token, name, args);
      expect(result.isError, name).toBe(true);
      expect(result.content?.[0]?.text, name).toContain("403 Forbidden");
    }
  });

  it("a demoted admin loses admin tools on the next call", async () => {
    const setRole = (role: string) =>
      env.AUTH_DB.prepare(`UPDATE "member" SET "role" = ? WHERE "organizationId" = ? AND "userId" = (SELECT "id" FROM "user" WHERE "email" = ?)`)
        .bind(role, a.orgId, "member-m@example.com")
        .run();
    await setRole("admin");
    expect((await callTool(m.token, "list_company_members")).isError).toBeUndefined();
    await setRole("member");
    const after = await callTool(m.token, "list_company_members");
    expect(after.isError).toBe(true);
    expect(after.content?.[0]?.text).toContain("403 Forbidden");
  });

  it("a removed member is refused on their very next call, with the same token", async () => {
    // Guard rails first: no removing yourself, and the same answer for a stranger as for someone in B.
    expect((await callTool(a.token, "remove_member", { email: "tenant-a@example.com" })).content?.[0]?.text).toContain("can't remove yourself");
    const stranger = await callTool(a.token, "remove_member", { email: "nobody@example.com" });
    const fromB = await callTool(a.token, "remove_member", { email: "tenant-b@example.com" });
    expect(fromB.content?.[0]?.text?.replace("tenant-b@example.com", "X")).toBe(stranger.content?.[0]?.text?.replace("nobody@example.com", "X"));

    const removed = await callTool(a.token, "remove_member", { email: "member-m@example.com" });
    expect(removed.isError, removed.content?.[0]?.text).toBeUndefined();

    const { status, body } = await callMcp(m.token, "tools/call", { name: "list_orders", arguments: {} });
    expect(status).toBe(403);
    expect(body.error?.message).toContain("no longer a member");
  });
});
