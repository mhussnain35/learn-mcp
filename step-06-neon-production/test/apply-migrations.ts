/// <reference types="@cloudflare/vitest-plugin/types" />
import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
      /** Test-only: the role that owns the tables (seeding, like neondb_owner). */
      OWNER_DATABASE_URL: string;
      /** Test-only: a superuser, which skips row-level security (the query check). */
      ADMIN_DATABASE_URL: string;
    }
  }
}

await applyD1Migrations(env.AUTH_DB, env.TEST_MIGRATIONS);
