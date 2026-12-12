/**
 * npm run db:seed -- <your-company-id>        (step-09 branch)
 * npm run db:seed:dev -- <your-company-id>    (step-09-dev branch)
 * npm run db:seed -- <company-id> --db HYPERDRIVE_ENTERPRISE   (a dedicated company)
 * Copies the demo sales data into your company. Find your company ID with the
 * query in NOTES.md (it is the org_id your access token carries).
 */
import { copyDemoData } from "../db/copy-demo-data.ts";
import { connect, databaseUrl, describeTarget } from "./env.ts";

const args = process.argv.slice(2);
// The first word that is neither a flag nor the value of --db.
const orgId = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--db");
if (!orgId) {
  console.error("Usage: npm run db:seed -- <your-company-id>");
  process.exit(1);
}

const url = databaseUrl();
const client = await connect(url);
try {
  const counts = await copyDemoData(client, orgId);
  console.log(`Copied demo data into ${orgId} on ${describeTarget(url)}:`, counts);
} finally {
  await client.end();
}
