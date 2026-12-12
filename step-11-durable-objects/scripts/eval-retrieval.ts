/**
 * npm run eval:retrieval -- --a <shared-company-id> --b <dedicated-company-id>
 *
 * Runs evals/retrieval.json against the real model: embeds each question
 * with bge-m3 (Workers AI's REST API), finds the three nearest passages in
 * that company's own database (a is on the shared tier, b on
 * HYPERDRIVE_ENTERPRISE), and prints found-in-the-top-three and correct
 * abstentions at the production threshold and across a sweep, so the
 * threshold is chosen from numbers. It is read-only.
 *
 * Needs WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .dev.vars, like
 * npm run embed. Load both companies with npm run embed first.
 */
import { readFileSync } from "node:fs";
import { score, sweep, type EvalQuestion } from "../evals/run.ts";
import { restEmbedder, THRESHOLDS } from "../src/ai.ts";
import { nearestPassages, type Passage } from "../src/policies.ts";
import { connect, databaseUrl, describeTarget } from "./env.ts";

const args = process.argv.slice(2);
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const orgs = { a: flag("--a"), b: flag("--b") };
if (!orgs.a || !orgs.b) {
  console.error("Usage: npm run eval:retrieval -- --a <shared-company-id> --b <dedicated-company-id>");
  process.exit(1);
}
const dedicated = flag("--db") ?? "HYPERDRIVE_ENTERPRISE";

try {
  process.loadEnvFile(".dev.vars");
} catch {
  /* the check below says what is missing */
}
const { WORKERS_AI_ACCOUNT_ID: accountId, WORKERS_AI_API_TOKEN: token } = process.env;
if (!accountId || !token) {
  console.error("Add WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN to .dev.vars.");
  process.exit(1);
}
const embed = restEmbedder(accountId, token);

const { questions } = JSON.parse(readFileSync("evals/retrieval.json", "utf8")) as { questions: EvalQuestion[] };
const vectors = await embed(questions.map((q) => q.question));

const urls = { a: databaseUrl([]), b: databaseUrl(["--db", dedicated]) };
const found = new Map<EvalQuestion, Passage[]>();
for (const company of ["a", "b"] as const) {
  const client = await connect(urls[company]);
  console.log(`company ${company}: ${describeTarget(urls[company])}`);
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgs[company]]);
    for (const [i, q] of questions.entries()) {
      if (q.company === company) found.set(q, await nearestPassages(client, orgs[company]!, vectors[i], 3));
    }
    await client.query("ROLLBACK");
  } finally {
    await client.end();
  }
}

const candidatesFor = (q: EvalQuestion) => found.get(q) ?? [];
console.log("\nEvery question's best match:");
for (const q of questions) {
  const best = candidatesFor(q)[0];
  console.log(`  ${best ? best.similarity.toFixed(2) : "none"}  [${q.company}] ${q.question}  ->  ${best ? `${best.document} line ${best.line}` : "nothing"}`);
}
console.log("\nSweep:");
for (const line of sweep(questions, candidatesFor, [0.3, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75])) console.log("  " + line);

const s = score(questions, candidatesFor, THRESHOLDS.model);
console.log(`\nAt the production threshold (${THRESHOLDS.model}): found ${s.found}/${s.answerable} in the top three, abstained ${s.abstained}/${s.offTopic}.`);
for (const miss of s.misses) console.log("  miss: " + miss);
