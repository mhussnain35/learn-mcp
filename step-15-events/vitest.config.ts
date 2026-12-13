import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  // The same D1 migrations `cf d1 migrations apply` uses, applied to the
  // local test database before each test file (see test/apply-migrations.ts).
  const migrations = await readD1Migrations("./migrations");

  return {
    plugins: [
      cloudflareTest(({ inject }) => ({
        config: true,
        // Workers AI only runs on Cloudflare. Tests use the test embedder, so
        // they never open a remote binding or ask for a Cloudflare login.
        remoteBindings: false,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values: a throwaway secret and a loopback URL.
            BETTER_AUTH_SECRET: "test-secret-not-for-production-0123456789abcdef",
            BETTER_AUTH_URL: "http://localhost",
            // The Postgres that test/global-setup.ts started and migrated:
            // the owner (for seeding) and a superuser (for the query check).
            OWNER_DATABASE_URL: inject("ownerUrl"),
            ADMIN_DATABASE_URL: inject("adminUrl"),
            DEDICATED_OWNER_DATABASE_URL: inject("dedicatedOwnerUrl"),
            DEDICATED_ADMIN_DATABASE_URL: inject("dedicatedAdminUrl"),
            // "yes" when the test Postgres has pgvector (test/global-setup.ts).
            PGVECTOR: inject("pgvector"),
            // Unit tests and CI embed with the deterministic test embedder:
            // no network, no Cloudflare login (src/ai.ts).
            EMBEDDER: "test",
          },
          // The Worker reaches Postgres only through HYPERDRIVE, as the
          // connector role, exactly as it does when deployed.
          hyperdrives: {
            HYPERDRIVE: inject("connectorUrl"),
            HYPERDRIVE_ENTERPRISE: inject("dedicatedConnectorUrl"),
          },
        },
      })),
    ],
    test: {
      globalSetup: ["./test/global-setup.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
