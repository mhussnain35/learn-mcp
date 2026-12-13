/**
 * npm run tenant:set-tier -- <company-id> dedicated HYPERDRIVE_ENTERPRISE
 * npm run tenant:set-tier -- <company-id> shared
 *
 * Puts a company on a tier by writing its row in the tenants table, in the
 * shared database, as the owner role. The Worker caches each company's tier
 * in KV for up to a minute, so the change takes effect within a minute.
 *
 * It moves no data: seed or copy the company's data into its new database
 * first (npm run db:seed -- <company-id> --db HYPERDRIVE_ENTERPRISE).
 */
import { connect, databaseUrl, describeTarget } from "./env.ts";

const [orgId, tier, binding] = process.argv.slice(2);
if (!orgId || !/^[A-Za-z0-9_-]{6,64}$/.test(orgId) || !["shared", "dedicated"].includes(tier ?? "")) {
  console.error("Usage: npm run tenant:set-tier -- <company-id> shared\n       npm run tenant:set-tier -- <company-id> dedicated HYPERDRIVE_<NAME>");
  process.exit(1);
}
if (tier === "dedicated" && !/^HYPERDRIVE_[A-Z0-9_]+$/.test(binding ?? "")) {
  console.error("A dedicated company needs the binding of its database, like HYPERDRIVE_ENTERPRISE.");
  process.exit(1);
}

const url = databaseUrl([]); // always the shared database: the control plane lives there
const client = await connect(url);
try {
  await client.query("BEGIN");
  // Forced row-level security covers the owner too, so set the company.
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `INSERT INTO tenants (org_id, tier, binding) VALUES ($1, $2, $3)
     ON CONFLICT (org_id) DO UPDATE SET tier = $2, binding = $3, updated_at = now()`,
    [orgId, tier, tier === "dedicated" ? binding : null],
  );
  await client.query("COMMIT");
  console.log(`${orgId} is now on the ${tier} tier${tier === "dedicated" ? ` (${binding})` : ""}, in ${describeTarget(url)}. Takes effect within a minute.`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end();
}
