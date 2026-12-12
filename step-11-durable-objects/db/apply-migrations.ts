/**
 * Applies the numbered SQL files in db/migrations/ in order, once each, and
 * records them in public.schema_migrations. Used by `npm run db:migrate` and
 * by the tests, so both run exactly the same steps.
 *
 * Each file runs in its own transaction: it applies completely or not at all.
 * An advisory lock stops two runs from applying the same file at once.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Client } from "pg";

const LOCK_ID = 5_005_005; // any fixed number; shared by every run

export async function applyMigrations(
  client: Client,
  dir: string,
  log: (line: string) => void = console.log,
  /** Which files to apply. Tests on a Postgres without pgvector skip the vector ones. */
  include: (file: string) => boolean = () => true,
): Promise<string[]> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name        text PRIMARY KEY,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )`);

  await client.query("SELECT pg_advisory_lock($1)", [LOCK_ID]);
  try {
    const files = (await readdir(dir)).filter((f) => /^\d{4}_.+\.sql$/.test(f) && include(f)).sort();
    const { rows } = await client.query<{ name: string }>("SELECT name FROM public.schema_migrations");
    const done = new Set(rows.map((r) => r.name));
    const applied: string[] = [];

    for (const file of files) {
      if (done.has(file)) {
        log(`skip   ${file} (already applied)`);
        continue;
      }
      const sql = await readFile(join(dir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO public.schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`Migration ${file} failed and was rolled back: ${(error as Error).message}`);
      }
      log(`apply  ${file}`);
      applied.push(file);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_ID]);
  }
}
