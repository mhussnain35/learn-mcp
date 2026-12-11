/**
 * Read the owner's connection string and open a connection for the npm
 * scripts. They run as the owner role (they change the schema); the Worker
 * never does.
 *   DATABASE_URL      the step-06 branch (production)
 *   DEV_DATABASE_URL  the step-06-dev branch, used when a script gets --dev
 */
import { Client as NeonClient, neonConfig } from "@neondatabase/serverless";
import { existsSync } from "node:fs";
import pg from "pg";
import WebSocket from "ws";

/**
 * A WebSocket that only uses IPv4. Some networks hand out IPv6 addresses but
 * can't actually route IPv6, and Node's built-in WebSocket then fails without
 * trying IPv4. The `ws` package lets us pick the address family.
 */
class IPv4WebSocket extends WebSocket {
  constructor(address: string | URL, protocols?: string | string[]) {
    super(address, protocols, { family: 4 });
  }
}

/** Turn whatever a failed connection throws into one readable line. */
function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  const e = error as { message?: string; error?: { message?: string }; type?: string };
  return e?.error?.message ?? e?.message ?? `connection ${e?.type ?? "failed"}`;
}

export function databaseUrl(args: string[] = process.argv.slice(2)): string {
  const name = args.includes("--dev") ? "DEV_DATABASE_URL" : "DATABASE_URL";
  if (!process.env[name] && existsSync(".dev.vars")) {
    process.loadEnvFile(".dev.vars");
  }
  const url = process.env[name];
  if (!url) {
    throw new Error(`${name} is not set. Put it in .dev.vars (see .dev.vars.example).`);
  }
  return url;
}

/** Host and database only, so logs never show the password. */
export function describeTarget(url: string): string {
  const u = new URL(url);
  return `${u.hostname}${u.pathname}`;
}

/**
 * Connect for a script. For Neon we use Neon's serverless driver, which talks
 * Postgres over a WebSocket on port 443 (HTTPS). Many home and office networks
 * block Postgres's own port 5432, and 443 is almost never blocked. Anywhere
 * else (a local Postgres) we use plain node-postgres. Both speak the same
 * query API, so the migration and seed code doesn't care which it gets.
 */
export async function connect(url: string): Promise<pg.Client> {
  const isNeon = new URL(url).hostname.endsWith(".neon.tech");
  if (isNeon) neonConfig.webSocketConstructor = IPv4WebSocket;
  const client = isNeon
    ? (new NeonClient({ connectionString: url }) as unknown as pg.Client)
    : new pg.Client({ connectionString: url });
  client.on("error", (error: unknown) => console.error("Postgres connection error:", describeError(error)));
  try {
    await client.connect();
  } catch (error) {
    throw new Error(`Could not connect to ${describeTarget(url)}: ${describeError(error)}`);
  }
  return client;
}
