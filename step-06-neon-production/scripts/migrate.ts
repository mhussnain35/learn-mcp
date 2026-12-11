/**
 * npm run db:migrate       (step-06 branch, DATABASE_URL)
 * npm run db:migrate:dev   (step-06-dev branch, DEV_DATABASE_URL)
 * Applies db/migrations/*.sql in order, once each.
 */
import { applyMigrations } from "../db/apply-migrations.ts";
import { connect, databaseUrl, describeTarget } from "./env.ts";

const url = databaseUrl();
console.log(`Migrating ${describeTarget(url)}`);
const client = await connect(url);
try {
  const applied = await applyMigrations(client, "db/migrations");
  console.log(applied.length ? `Done: ${applied.length} applied.` : "Done: already up to date.");
} finally {
  await client.end();
}
