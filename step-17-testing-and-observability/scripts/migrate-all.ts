/**
 * npm run db:migrate:all
 * Applies db/migrations/*.sql to every tenant database, the same files in the
 * same order: the shared database (DATABASE_URL) first, then each dedicated
 * company's own (every TENANT_DATABASE_URL_<NAME> in .dev.vars). Stops at
 * the first failure, so no database runs ahead of a broken migration.
 */
import { applyMigrations } from "../db/apply-migrations.ts";
import { allTenantDatabases, connect, describeTarget } from "./env.ts";

for (const { binding, url } of allTenantDatabases()) {
  console.log(`\n${binding}: ${describeTarget(url)}`);
  const client = await connect(url);
  try {
    const applied = await applyMigrations(client, "db/migrations");
    console.log(applied.length ? `Done: ${applied.length} applied.` : "Done: already up to date.");
  } finally {
    await client.end();
  }
}
