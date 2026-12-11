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
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values: a throwaway secret and a loopback URL.
            BETTER_AUTH_SECRET: "test-secret-not-for-production-0123456789abcdef",
            BETTER_AUTH_URL: "http://localhost",
            // The Postgres that test/global-setup.ts started and migrated.
            DATABASE_URL: inject("databaseUrl"),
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
