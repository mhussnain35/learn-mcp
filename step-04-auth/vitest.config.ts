import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  // The same migrations `cf d1 migrations apply` uses, applied to the local
  // test database before each test file (see test/apply-migrations.ts).
  const migrations = await readD1Migrations("./migrations");

  return {
    plugins: [
      cloudflareTest({
        config: true,
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            // Test-only values: a throwaway secret and a loopback URL.
            BETTER_AUTH_SECRET: "test-secret-not-for-production-0123456789abcdef",
            BETTER_AUTH_URL: "http://localhost",
          },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
