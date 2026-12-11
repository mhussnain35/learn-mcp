/**
 * npm run db:migrate
 * Applies db/migrations/*.sql to the database in DATABASE_URL.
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
