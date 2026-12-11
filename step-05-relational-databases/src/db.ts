import { Client } from "pg";

/**
 * Open one Postgres connection for one piece of work, then close it.
 * Workers don't keep connections between requests (step 6 adds Hyperdrive to
 * pool them). The error listener matters: without it, a connection that
 * drops mid-request is an unhandled error that takes the whole request down.
 */
export async function withDb<T>(
  databaseUrl: string,
  work: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: databaseUrl });
  let closing = false;
  client.on("error", (error) => {
    // Closing the socket ourselves can fire one last error; that's not news.
    if (!closing) console.error("Postgres connection error:", error.message);
  });
  await client.connect();
  try {
    return await work(client);
  } finally {
    closing = true;
    await client.end().catch(() => {});
  }
}
