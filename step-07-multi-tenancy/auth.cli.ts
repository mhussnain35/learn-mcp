/**
 * Config for Better Auth's CLI only (`npx auth generate`). The CLI runs in
 * Node, so it gets an in-memory SQLite database (same dialect as D1) instead
 * of the D1 binding. It reads the plugins from src/auth.ts, so the generated
 * migration always matches the Worker. Never imported by the Worker.
 */
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./src/auth";

export const auth = createAuth(
  {
    AUTH_DB: undefined as unknown as D1Database, // not used by the CLI
    BETTER_AUTH_SECRET: "cli-only-not-a-real-secret-cli-only-000",
    BETTER_AUTH_URL: "https://learn-mcp-step-07.httpshussnainkhanworkersdev.workers.dev",
  },
  { database: new DatabaseSync(":memory:") },
);
