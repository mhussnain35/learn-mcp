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
 *
 * pgvector: migration 0008 needs the `vector` extension, which the bundled
 * embedded-postgres doesn't ship. So setup first looks for a system Postgres
 * that has it (Ubuntu: sudo apt install postgresql postgresql-16-pgvector;
 * GitHub Actions: the same) and starts a throwaway server from its binaries.
 * With none, it falls back to embedded-postgres, skips migrations 0008 and
 * 0009, and the pgvector tests skip themselves (they say so).
 *
 * Two databases, like the two tiers in TENANCY.md: stockroom_test (shared
 * tables, behind HYPERDRIVE) and stockroom_dedicated (the enterprise
 * company's own, behind HYPERDRIVE_ENTERPRISE), both with every migration.
 */
import EmbeddedPostgres from "embedded-postgres";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { promisify } from "node:util";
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
    dedicatedOwnerUrl: string;
    dedicatedConnectorUrl: string;
    dedicatedAdminUrl: string;
    /** "yes" when the test Postgres has the vector extension, else "no". */
    pgvector: "yes" | "no";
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

const run = promisify(execFile);

/** A system Postgres with pgvector, if this machine has one: its bin folder. */
function systemPostgres(): string | null {
  const root = "/usr/lib/postgresql";
  if (!existsSync(root)) return null;
  const versions = readdirSync(root).filter((v) => /^\d+$/.test(v)).sort((x, y) => Number(y) - Number(x));
  for (const v of versions) {
    const bin = `${root}/${v}/bin`;
    if (existsSync(`${bin}/initdb`) && existsSync(`${bin}/pg_ctl`) && existsSync(`/usr/share/postgresql/${v}/extension/vector.control`)) {
      return bin;
    }
  }
  return null;
}

interface TestServer {
  port: number;
  pgvector: boolean;
  stop: () => Promise<void>;
}

async function startSystem(bin: string): Promise<TestServer> {
  const port = await freePort();
  const dir = await mkdtemp(join(tmpdir(), "stockroom-pgv-"));
  // initdb refuses to run as root (a container); drop to the postgres user then.
  const asRoot = process.getuid?.() === 0;
  const wrap = (cmd: string, args: string[]): [string, string[]] =>
    asRoot ? ["runuser", ["-u", "postgres", "--", cmd, ...args]] : [cmd, args];
  if (asRoot) await run("chown", ["postgres", dir]);
  const data = join(dir, "data");
  const exec = (cmd: string, args: string[]) => {
    const [c, a] = wrap(cmd, args);
    return run(c, a);
  };
  await exec(`${bin}/initdb`, ["-D", data, "-U", "postgres", "--auth=trust", "-E", "UTF8"]);
  await exec(`${bin}/pg_ctl`, [
    "start", "-w", "-D", data, "-l", join(dir, "log"),
    "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off -c max_connections=200`,
  ]);
  return {
    port,
    pgvector: true,
    stop: async () => {
      await exec(`${bin}/pg_ctl`, ["stop", "-m", "immediate", "-D", data]).catch(() => {});
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function startEmbedded(): Promise<TestServer> {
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
  return {
    port,
    pgvector: false,
    stop: async () => {
      await server.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export default async function setup(project: TestProject) {
  const bin = systemPostgres();
  const { port, pgvector, stop } = bin ? await startSystem(bin) : await startEmbedded();
  if (!pgvector) {
    console.warn("\nNo Postgres with pgvector found: the pgvector tests will be skipped.\n  Ubuntu: sudo apt install postgresql postgresql-16-pgvector\n");
  }

  const url = (user: string, password: string, db = "stockroom_test") =>
    `postgresql://${user}:${password}@127.0.0.1:${port}/${db}`;
  const adminUrl = url("postgres", "postgres");

  // The owner: may create roles (0005 needs that), nothing more.
  const admin = new pg.Client({ connectionString: url("postgres", "postgres", "postgres") });
  await admin.connect();
  try {
    await admin.query(`CREATE ROLE stockroom_owner LOGIN CREATEROLE PASSWORD '${OWNER_PASSWORD}'`);
    await admin.query("CREATE DATABASE stockroom_test OWNER stockroom_owner");
    await admin.query("CREATE DATABASE stockroom_dedicated OWNER stockroom_owner");
  } finally {
    await admin.end();
  }
  // Older pgvector builds aren't "trusted", so a non-superuser can't create
  // the extension. On Neon the owner can; here the superuser does it once.
  if (pgvector) {
    for (const db of ["stockroom_test", "stockroom_dedicated"]) {
      const su = new pg.Client({ connectionString: url("postgres", "postgres", db) });
      await su.connect();
      try {
        await su.query("CREATE EXTENSION IF NOT EXISTS vector");
      } finally {
        await su.end();
      }
    }
  }

  // Same migrations on both databases, exactly as npm run db:migrate:all does.
  for (const db of ["stockroom_test", "stockroom_dedicated"]) {
    const owner = new pg.Client({ connectionString: url("stockroom_owner", OWNER_PASSWORD, db) });
    await owner.connect();
    try {
      await applyMigrations(owner, "db/migrations", () => {}, (f) => pgvector || !/^000[89]_/.test(f));
      // On Neon you set this with npm run db:connector (see NOTES.md).
      await owner.query(`ALTER ROLE stockroom_app PASSWORD '${CONNECTOR_PASSWORD}'`);
    } finally {
      await owner.end();
    }
  }

  project.provide("ownerUrl", url("stockroom_owner", OWNER_PASSWORD));
  project.provide("connectorUrl", url("stockroom_app", CONNECTOR_PASSWORD));
  project.provide("adminUrl", adminUrl);
  project.provide("dedicatedOwnerUrl", url("stockroom_owner", OWNER_PASSWORD, "stockroom_dedicated"));
  project.provide("dedicatedConnectorUrl", url("stockroom_app", CONNECTOR_PASSWORD, "stockroom_dedicated"));
  project.provide("dedicatedAdminUrl", url("postgres", "postgres", "stockroom_dedicated"));
  project.provide("pgvector", pgvector ? "yes" : "no");
  return stop;
}
