/**
 * Runs once, in Node, before the tests. Gives the run its own Postgres:
 * - TEST_DATABASE_URL, if set (for example a throwaway Neon branch), or
 * - a local Postgres started here with embedded-postgres and thrown away after.
 * Either way the migrations are applied the same way `npm run db:migrate` does.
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
    databaseUrl: string;
  }
}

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
  let databaseUrl = process.env.TEST_DATABASE_URL;
  let stop = async () => {};

  if (!databaseUrl) {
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
    await server.createDatabase("stockroom_test");
    databaseUrl = `postgresql://postgres:postgres@127.0.0.1:${port}/stockroom_test`;
    stop = async () => {
      await server.stop();
      await rm(dir, { recursive: true, force: true });
    };
  }

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await applyMigrations(client, "db/migrations", () => {});
  } finally {
    await client.end();
  }

  project.provide("databaseUrl", databaseUrl);
  return stop;
}
