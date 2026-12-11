/**
 * npm run db:seed -- <your-company-id>
 * Copies the demo sales data into your company. Find your company ID with the
 * query in NOTES.md (it is the org_id your access token carries).
 */
import { copyDemoData } from "../db/copy-demo-data.ts";
import { connect, databaseUrl, describeTarget } from "./env.ts";

const orgId = process.argv[2];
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
