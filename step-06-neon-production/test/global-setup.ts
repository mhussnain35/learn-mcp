/**
 * Runs once, in Node, before the tests. Starts a throwaway local Postgres
 * with embedded-postgres and sets it up like a Neon branch, with three roles:
 *
 * - stockroom_owner: owns the database and runs the migrations, like
 *   neondb_owner. Not a superuser, so forced row-level security applies to it.
 * - stockroom_app: the connector role from migration 0005, the only role the
 *   Worker uses (through the HYPERDRIVE binding).
 * - postgres: a superuser, which skips row-level security. Only the query
 *   check in test/rls.test.ts uses it, to catch a query with no org_id filter.
 */
import EmbeddedPostgres from "embedded-postgres";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { applyMigrations } from "../db/apply-migrations.ts";

declare module "vitest" {
  export interface ProvidedContext {
    ownerUrl: string;
    connectorUrl: string;
    adminUrl: string;
  }
}

// Test-only passwords for a database that exists for one test run.
const OWNER_PASSWORD = "owner-test-password";
const CONNECTOR_PASSWORD = "connector-test-password";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

export default async function setup(project: TestProject) {
  // embedded-postgres creates the folder itself, with the right owner.
  const dir = join(tmpdir(), `stockroom-pg-${randomUUID()}`);
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir: dir,
    user: "postgres",
    password: "postgres",
    port,
    persistent: false,
    onLog: () => {},
  });
  await server.initialise();
  await server.start();
  const stop = async () => {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  };

  const url = (user: string, password: string, db = "stockroom_test") =>
    `postgresql://${user}:${password}@127.0.0.1:${port}/${db}`;
  const adminUrl = url("postgres", "postgres");

  // The owner: may create roles (0005 needs that), nothing more.
  const admin = new pg.Client({ connectionString: url("postgres", "postgres", "postgres") });
  await admin.connect();
  try {
    await admin.query(`CREATE ROLE stockroom_owner LOGIN CREATEROLE PASSWORD '${OWNER_PASSWORD}'`);
    await admin.query("CREATE DATABASE stockroom_test OWNER stockroom_owner");
  } finally {
    await admin.end();
  }

  const ownerUrl = url("stockroom_owner", OWNER_PASSWORD);
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  try {
    await applyMigrations(owner, "db/migrations", () => {});
    // On Neon you set this by hand in the SQL editor (see NOTES.md).
    await owner.query(`ALTER ROLE stockroom_app PASSWORD '${CONNECTOR_PASSWORD}'`);
  } finally {
    await owner.end();
  }

  project.provide("ownerUrl", ownerUrl);
  project.provide("connectorUrl", url("stockroom_app", CONNECTOR_PASSWORD));
  project.provide("adminUrl", adminUrl);
  return stop;
}
