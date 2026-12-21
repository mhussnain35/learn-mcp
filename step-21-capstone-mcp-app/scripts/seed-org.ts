/**
 * npm run db:seed -- <your-company-id>        (the shared database)
 * npm run db:seed:dev -- <your-company-id>    (the dev branch)
 * npm run db:seed -- <company-id> --db HYPERDRIVE_ENTERPRISE   (a dedicated company)
 * Seeds your company with sample inventory: 3 suppliers, 10 items, opening
 * counts (several below their reorder level). Find your company ID with the
 * query in NOTES.md (it is the org_id your access token carries).
 */
import { seedInventory } from "../db/seed-inventory.ts";
import { connect, databaseUrl, describeTarget } from "./env.ts";

const args = process.argv.slice(2);
const orgId = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--db");
if (!orgId) {
  console.error("Usage: npm run db:seed -- <your-company-id>");
  process.exit(1);
}

const url = databaseUrl();
const client = await connect(url);
try {
  const counts = await seedInventory(client, orgId);
  console.log(`Seeded inventory into ${orgId} on ${describeTarget(url)}:`, counts);
} finally {
  await client.end();
}
