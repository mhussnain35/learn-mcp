/**
 * The only way tools reach Neon. forTenant opens one connection (through
 * Hyperdrive when deployed), starts a transaction, sets the company for that
 * transaction only, runs the tool's queries and commits.
 *
 * The company always comes from the verified token (the caller that
 * src/index.ts resolved), never from tool input.
 */
import { Client } from "pg";

/**
 * An error the model can act on: bad input, a customer or product that isn't
 * there. Its message goes back to the client as written, so it must never
 * hold another company's data.
 */
export class ToolError extends Error {}

/** One "not found" for a row that is missing and one that belongs to someone else. */
export function notFound(what: string, ids: string[]): ToolError {
  return new ToolError(`${what} not found: ${ids.join(", ")}. Check the ID and try again.`);
}

export async function forTenant<T>(
  connectionString: string,
  orgId: string,
  work: (tx: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString });
  let closing = false;
  client.on("error", (error: Error & { code?: string }) => {
    // Closing the socket ourselves can fire one last error; that's not news.
    if (!closing) console.error("postgres connection error", { org: orgId, code: error.code ?? "unknown" });
  });

  await client.connect();
  try {
    await client.query("BEGIN");
    // true = local to this transaction. A session-level SET would stay on the
    // pooled connection and hand this company to the next request (lesson 19.9).
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error instanceof ToolError) throw error;
    // Log the Postgres error code only: messages can quote row values
    // ("Key (email)=(...) already exists"), and logs must hold no rows.
    const code = (error as { code?: string }).code ?? "unknown";
    console.error("database error", { org: orgId, code });
    throw new Error(`The database couldn't complete this request (code ${code}). Try again in a moment.`);
  } finally {
    closing = true;
    await client.end().catch(() => {});
  }
}
