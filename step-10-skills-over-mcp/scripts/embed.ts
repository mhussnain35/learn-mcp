/**
 * npm run embed -- <company-id> --set a              (shared tier, step-10 branch)
 * npm run embed -- <company-id> --set b --db HYPERDRIVE_ENTERPRISE
 *
 * Loads a company's sales policies and product descriptions with their
 * embeddings. Splits each data/policies/<set>/*.md into one passage per
 * rule, embeds them with bge-m3 through Workers AI's REST API, and writes
 * them with the company set for the transaction, like the Worker does.
 *
 * Runs on your machine as the database owner. It needs, in the git-ignored
 * .dev.vars (never committed, and named so `cf` doesn't pick them up):
 *   WORKERS_AI_ACCOUNT_ID=<your Cloudflare account ID>
 *   WORKERS_AI_API_TOKEN=<an API token with Workers AI: Read>
 */
import { readdirSync, readFileSync } from "node:fs";
import { embedAll, restEmbedder } from "../src/ai.ts";
import { passageText, replaceDocument, splitRules } from "../src/policies.ts";
import { connect, databaseUrl, describeTarget } from "./env.ts";

const args = process.argv.slice(2);
const orgId = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--db" && args[i - 1] !== "--set");
const set = args[args.indexOf("--set") + 1];
if (!orgId || !["a", "b"].includes(set ?? "")) {
  console.error("Usage: npm run embed -- <company-id> --set a|b [--db HYPERDRIVE_ENTERPRISE]");
  process.exit(1);
}
if (!/^[A-Za-z0-9_-]{6,64}$/.test(orgId) || /^[A-Z_]+$/.test(orgId)) {
  console.error(`Not a valid company ID: ${orgId}`);
  process.exit(1);
}

const url = databaseUrl();
if (!process.env.WORKERS_AI_API_TOKEN && !process.env.WORKERS_AI_ACCOUNT_ID) {
  try {
    process.loadEnvFile(".dev.vars");
  } catch {
    /* no .dev.vars: the check below says what is missing */
  }
}
const accountId = process.env.WORKERS_AI_ACCOUNT_ID;
const token = process.env.WORKERS_AI_API_TOKEN;
if (!accountId || !token) {
  console.error("Add WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN to .dev.vars (see the comments at the top of scripts/embed.ts).");
  process.exit(1);
}
const embed = restEmbedder(accountId, token);

const dir = `data/policies/${set}`;
const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();

const client = await connect(url);
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

  let passages = 0;
  for (const file of files) {
    const text = readFileSync(`${dir}/${file}`, "utf8");
    const documentId = file.replace(/\.md$/, "");
    const title = /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? documentId;
    const rules = splitRules(text);
    const vectors = await embedAll(embed, rules.map((r) => passageText(title, r)));
    await replaceDocument(client, orgId, "embed-script", documentId, title, rules, vectors);
    passages += rules.length;
    console.log(`  ${documentId}: ${rules.length} passages`);
  }

  // Product descriptions, for find_products.
  const { rows: products } = await client.query<{ product_id: string; description: string }>(
    "SELECT product_id, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
    [orgId],
  );
  const productVectors = await embedAll(embed, products.map((p) => p.description));
  for (const [i, p] of products.entries()) {
    await client.query(
      "UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2",
      [orgId, p.product_id, `[${productVectors[i].join(",")}]`],
    );
  }
  await client.query("COMMIT");
  console.log(`Loaded ${passages} policy passages and ${products.length} product descriptions into ${orgId} on ${describeTarget(url)}.`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
