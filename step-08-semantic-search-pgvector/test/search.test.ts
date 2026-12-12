/// <reference types="@cloudflare/vitest-plugin/types" />
/**
 * Search by meaning (step 8), end to end through the MCP server: two
 * companies, one on each tier, each loading its own policies with the
 * admin-only add_policy_document tool and searching them with
 * search_sales_policy. Needs a Postgres with pgvector (test/global-setup.ts);
 * without one, these tests skip and say so.
 *
 * - Cites or abstains: every passage has a document and line; off-topic
 *   questions return abstained: true and no passages.
 * - Isolation: one company's search never returns another company's passage,
 *   in the same database (a third company C) and across tiers (B).
 * - The question set in evals/retrieval.json, scored against evals/baseline.json.
 */
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { copyDemoData } from "../db/copy-demo-data";
import { score, type EvalQuestion } from "../evals/run";
import { THRESHOLDS, testEmbed } from "../src/ai";
import { nearestPassages, vectorLiteral, type Passage } from "../src/policies";
import baseline from "../evals/baseline.json";
import { questions } from "../evals/retrieval.json";
import aCredit from "../data/policies/a/credit-terms.md?raw";
import aDiscounts from "../data/policies/a/discounts.md?raw";
import aReturns from "../data/policies/a/returns.md?raw";
import bCredit from "../data/policies/b/credit-terms.md?raw";
import bDiscounts from "../data/policies/b/discounts.md?raw";
import bReturns from "../data/policies/b/returns.md?raw";
import { callTool, connectNewUser, orgOf, registerClient } from "./helpers";

const HAS_VECTOR = env.PGVECTOR === "yes";
const SETS = {
  a: { discounts: aDiscounts, returns: aReturns, "credit-terms": aCredit },
  b: { discounts: bDiscounts, returns: bReturns, "credit-terms": bCredit },
} as const;
const TITLES = { discounts: "Discount policy", returns: "Returns policy", "credit-terms": "Credit terms" } as const;
const C_ORG = "org_c_shared_tier"; // a third company in A's own database
const C_ONLY = "Zebra stripe refunds are issued in gold coins.";

let a: { token: string; orgId: string };
let b: { token: string; orgId: string };
let shared: Client;
let dedicated: Client;

async function open(connectionString: string): Promise<Client> {
  const c = new Client({ connectionString });
  c.on("error", () => {});
  await c.connect();
  return c;
}

/** Run `work` as the connector for one company, as the Worker does, then roll back. */
async function asConnector<T>(binding: Hyperdrive, orgId: string | null, work: (c: Client) => Promise<T>): Promise<T> {
  const c = await open(binding.connectionString);
  try {
    await c.query("BEGIN");
    if (orgId) await c.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return await work(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    await c.end();
  }
}

async function search(token: string, question: string) {
  const result = await callTool(token, "search_sales_policy", { question });
  expect(result.isError, result.content?.[0]?.text).toBeUndefined();
  return result.structuredContent as { abstained: boolean; message: string; passages: Passage[] };
}

async function addAll(token: string, set: (typeof SETS)[keyof typeof SETS]) {
  for (const [id, text] of Object.entries(set)) {
    const result = await callTool(token, "add_policy_document", { document_id: id, title: TITLES[id as keyof typeof TITLES], text });
    expect(result.isError, result.content?.[0]?.text).toBeUndefined();
  }
}

beforeAll(async () => {
  if (!HAS_VECTOR) {
    console.warn("pgvector tests skipped: no Postgres with pgvector (Ubuntu: sudo apt install postgresql postgresql-16-pgvector)");
    return;
  }
  const clientId = await registerClient();
  const ua = await connectNewUser(clientId, "search-a@example.com");
  const ub = await connectNewUser(clientId, "search-b@example.com");
  a = { token: ua.token, orgId: orgOf(ua.token) };
  b = { token: ub.token, orgId: orgOf(ub.token) };

  shared = await open(env.OWNER_DATABASE_URL);
  dedicated = await open(env.DEDICATED_OWNER_DATABASE_URL);

  // A is on the shared tier. B is on the dedicated tier: its tenants row says
  // so, and its data sits only in the dedicated database.
  await copyDemoData(shared, a.orgId);
  await copyDemoData(dedicated, b.orgId);
  await shared.query("BEGIN");
  await shared.query("SELECT set_config('app.tenant_id', $1, true)", [b.orgId]);
  await shared.query("INSERT INTO tenants (org_id, tier, binding) VALUES ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [b.orgId]);
  await shared.query("COMMIT");

  // Product descriptions are in the migration; their embeddings (which `npm
  // run embed` makes with the real model) are made here with the test embedder.
  for (const [owner, orgId] of [[shared, a.orgId], [dedicated, b.orgId]] as const) {
    await owner.query("BEGIN");
    await owner.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const { rows } = await owner.query<{ product_id: string; description: string }>("SELECT product_id, description FROM products WHERE org_id = $1", [orgId]);
    for (const r of rows) {
      await owner.query("UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [orgId, r.product_id, vectorLiteral(testEmbed(r.description))]);
    }
    await owner.query("COMMIT");
  }

  // Company C: shares A's database and has one passage nobody else may see.
  await shared.query("BEGIN");
  await shared.query("SELECT set_config('app.tenant_id', $1, true)", [C_ORG]);
  await shared.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'secret', 'C secrets')", [C_ORG]);
  await shared.query("INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, 'secret', 1, $2, $3::vector)", [C_ORG, C_ONLY, vectorLiteral(testEmbed(C_ONLY))]);
  await shared.query("COMMIT");

  await addAll(a.token, SETS.a);
  await addAll(b.token, SETS.b);
});

afterAll(async () => {
  await shared?.end();
  await dedicated?.end();
});

describe.skipIf(!HAS_VECTOR)("search_sales_policy cites or abstains", () => {
  it("returns the passage that answers the question, with its document and line", async () => {
    const answer = await search(a.token, "Can I give a 15% discount to a new customer?");
    expect(answer.abstained).toBe(false);
    expect(answer.passages.length).toBeLessThanOrEqual(3);
    const cited = answer.passages.find((p) => p.document === "discounts" && p.line === 5);
    expect(cited?.text).toMatch(/new customer may receive at most 5%/);
    expect(cited?.title).toBe("Discount policy");
    for (const p of answer.passages) expect(p.similarity).toBeGreaterThanOrEqual(THRESHOLDS.test);
    // Best first.
    expect(answer.passages.map((p) => p.similarity)).toEqual([...answer.passages.map((p) => p.similarity)].sort((x, y) => y - x));
  });

  it("abstains, with a message for the model, when the policies don't cover it", async () => {
    const answer = await search(a.token, "What is the dress code for the shop floor?");
    expect(answer).toMatchObject({ abstained: true, passages: [] });
    expect(answer.message).toMatch(/policies don't cover it/);
  });

  it("gives each company its own rule for the same question", async () => {
    const question = "What is the most discount a salesperson can offer?";
    const fromA = await search(a.token, question);
    const fromB = await search(b.token, question);
    expect(fromA.passages[0]).toMatchObject({ document: "discounts", line: 3 });
    expect(fromA.passages[0].text).toContain("up to 10%");
    expect(fromB.passages[0]).toMatchObject({ document: "discounts", line: 3 });
    expect(fromB.passages[0].text).toContain("up to 5%");
  });

  it("is read-only and says to cite", async () => {
    const { body } = await (await import("./helpers")).callMcp(a.token, "tools/list");
    const tool = body.result?.tools?.find((t) => t.name === "search_sales_policy") as { description?: string; annotations?: { readOnlyHint?: boolean } };
    expect(tool.annotations?.readOnlyHint).toBe(true);
    expect(tool.description).toMatch(/cite/);
    expect(tool.description).toMatch(/abstained/);
  });
});

describe.skipIf(!HAS_VECTOR)("one company's search never returns another company's passage", () => {
  const questions = [
    "Are zebra stripe refunds issued in gold coins?",
    "What is the most discount a salesperson can offer?",
    "How long can an unopened item be returned?",
    "How many days does a customer get to pay an invoice?",
    "Can a new customer get a discount on the first order?",
  ];

  it("A, in the same database as C, never sees C's passage, whatever it asks", async () => {
    for (const q of questions) {
      const answer = await search(a.token, q);
      expect(JSON.stringify(answer), q).not.toContain("gold coins");
      expect(JSON.stringify(answer), q).not.toContain("C secrets");
    }
    // Asked word for word, A abstains rather than reaching for C's passage.
    const exact = await search(a.token, C_ONLY);
    expect(exact.abstained).toBe(true);
  });

  it("A and B each get only their own text, across tiers", async () => {
    const bTexts = Object.values(SETS.b).flatMap((doc) => doc.split("\n").filter((l) => /^\d/.test(l)).map((l) => l.replace(/^\d+\.\s+/, "")));
    const aTexts = Object.values(SETS.a).flatMap((doc) => doc.split("\n").filter((l) => /^\d/.test(l)).map((l) => l.replace(/^\d+\.\s+/, "")));
    for (const q of questions) {
      for (const p of (await search(a.token, q)).passages) expect(aTexts, `A saw: ${p.text}`).toContain(p.text);
      for (const p of (await search(b.token, q)).passages) expect(bTexts, `B saw: ${p.text}`).toContain(p.text);
    }
  });

  it("the policy tables hand the connector only the caller's rows, with no WHERE clause at all", async () => {
    await asConnector(env.HYPERDRIVE, a.orgId, async (c) => {
      const { rows } = await c.query("SELECT DISTINCT org_id FROM policy_passages");
      expect(rows).toEqual([{ org_id: a.orgId }]);
    });
    await asConnector(env.HYPERDRIVE, C_ORG, async (c) => {
      const { rows } = await c.query("SELECT content FROM policy_passages");
      expect(rows).toEqual([{ content: C_ONLY }]);
    });
    await asConnector(env.HYPERDRIVE, null, async (c) => {
      const { rows } = await c.query("SELECT count(*)::int AS n FROM policy_passages");
      expect(rows[0].n).toBe(0); // no company set: nothing, not everything
    });
  });

  it("B's passages exist only in B's own database", async () => {
    const countIn = (binding: Hyperdrive, orgId: string) =>
      asConnector(binding, orgId, async (c) => (await c.query("SELECT count(*)::int AS n FROM policy_passages")).rows[0].n as number);
    expect(await countIn(env.HYPERDRIVE_ENTERPRISE, b.orgId)).toBe(18);
    expect(await countIn(env.HYPERDRIVE, b.orgId)).toBe(0);
    expect(await countIn(env.HYPERDRIVE, a.orgId)).toBe(18);
  });

  it("a passage can't be written under another company's name", async () => {
    await asConnector(env.HYPERDRIVE, a.orgId, async (c) => {
      await c.query("SAVEPOINT s");
      await expect(
        c.query("INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, 'sneak', 'x')", [C_ORG]),
      ).rejects.toThrow(/row-level security/);
      await c.query("ROLLBACK TO SAVEPOINT s");
    });
  });
});

describe.skipIf(!HAS_VECTOR)("add_policy_document", () => {
  it("replaces the previous version of a document, never adding to it", async () => {
    const before = await search(a.token, "How long do customers have to return sealed items?");
    expect(before.passages.some((p) => p.document === "returns" && p.line === 3 && p.text.includes("14 days"))).toBe(true);

    const saved = await callTool(a.token, "add_policy_document", {
      document_id: "returns",
      title: "Returns policy",
      text: "# Returns\n\n1. Sealed items can be returned within 21 days of delivery.\n2. Opened items cannot be returned.",
    });
    expect(saved.structuredContent).toEqual({ documentId: "returns", title: "Returns policy", passages: 2 });

    const after = await search(a.token, "How long do customers have to return sealed items?");
    expect(after.passages.some((p) => p.text.includes("21 days"))).toBe(true);
    expect(JSON.stringify(after)).not.toContain("14 days");
    const count = await asConnector(env.HYPERDRIVE, a.orgId, async (c) => (await c.query("SELECT count(*)::int AS n FROM policy_passages WHERE document_id = 'returns'")).rows[0].n);
    expect(count).toBe(2);

    // Put the original back for the tests that follow.
    await callTool(a.token, "add_policy_document", { document_id: "returns", title: TITLES.returns, text: SETS.a.returns });
  });

  it("refuses a document that is too large, has no rules or has a bad ID, and saves nothing", async () => {
    const big = await callTool(a.token, "add_policy_document", { document_id: "big", title: "Big", text: "1. A rule.\n".repeat(3000) });
    expect(big.isError).toBe(true);
    expect(big.content?.[0]?.text).toMatch(/too large/);
    const none = await callTool(a.token, "add_policy_document", { document_id: "none", title: "None", text: "Just words." });
    expect(none.isError).toBe(true);
    expect(none.content?.[0]?.text).toMatch(/No rules found/);
    const { body } = await (await import("./helpers")).callMcp(a.token, "tools/call", { name: "add_policy_document", arguments: { document_id: "Bad ID!", title: "x", text: "1. x" } });
    expect(JSON.stringify(body)).toMatch(/lowercase/);
    const docs = await asConnector(env.HYPERDRIVE, a.orgId, async (c) => (await c.query("SELECT document_id FROM policy_documents ORDER BY 1")).rows.map((r) => r.document_id));
    expect(docs).toEqual(["credit-terms", "discounts", "returns"]);
  });
});

describe.skipIf(!HAS_VECTOR)("find_products searches descriptions by meaning", () => {
  it("finds products from what they are for, scoped to the company", async () => {
    const result = await callTool(a.token, "find_products", { query: "something for frying" });
    const names = (result.structuredContent as { products: Array<{ name: string }> }).products.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining(["Cooking Oil 5L", "Canola Oil 3L"]));
    expect(names).not.toContain("Washing Powder 1kg");

    const chilled = await callTool(b.token, "find_products", { query: "a drink to serve chilled" });
    expect((chilled.structuredContent as { products: Array<{ name: string }> }).products.map((p) => p.name)).toContain("Mango Juice 1L");
  });

  it("returns nothing, and says so, when no product matches", async () => {
    const result = await callTool(a.token, "find_products", { query: "quantum entanglement textbook" });
    expect(result.structuredContent).toEqual({ products: [] });
    expect(result.content?.[0]?.text).toMatch(/No product/);
  });
});

describe.skipIf(!HAS_VECTOR)("the retrieval question set", () => {
  it("finds the cited rule and abstains where it should, no worse than the recorded baseline", async () => {
    const all = questions as EvalQuestion[];
    const found = new Map<EvalQuestion, Passage[]>();
    for (const q of all) {
      const orgId = q.company === "a" ? a.orgId : b.orgId;
      const binding = q.company === "a" ? env.HYPERDRIVE : env.HYPERDRIVE_ENTERPRISE;
      found.set(q, await asConnector(binding, orgId, (c) => nearestPassages(c, orgId, testEmbed(q.question), 3)));
    }
    const result = score(all, (q) => found.get(q) ?? [], THRESHOLDS.test);
    console.log(`retrieval (test embedder): found ${result.found}/${result.answerable}, abstained ${result.abstained}/${result.offTopic}`);
    expect(all).toHaveLength(12);
    expect(all.filter((q) => q.company === "a")).toHaveLength(6);
    expect(result.misses).toEqual([]);
    expect(result.found).toBeGreaterThanOrEqual(baseline.found);
    expect(result.abstained).toBeGreaterThanOrEqual(baseline.abstained);
  });
});
