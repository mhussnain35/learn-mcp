/**
 * Embeddings: turning text into the list of numbers pgvector searches.
 *
 * One model embeds both the passages and the questions: bge-m3 on Workers AI,
 * 1,024 numbers per text. Vectors from two different models are not
 * comparable (similarity only means something inside one model's space), so
 * there is exactly one place that chooses the model, here.
 *
 * Three ways in, one result shape:
 * - the Worker's AI binding (deployed and `cf dev`),
 * - Workers AI's REST API (npm run embed and npm run eval:retrieval, which run
 *   on a laptop, with a token kept in .dev.vars as WORKERS_AI_API_TOKEN),
 * - a deterministic test embedder (unit tests and CI: no network at all).
 */

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const DIMENSIONS = 1024;

/** The most texts one request embeds (the model's own batch limit is higher). */
export const MAX_BATCH = 50;

declare global {
  namespace Cloudflare {
    interface Env {
      /** "test" selects the deterministic test embedder. Unset in production. */
      EMBEDDER?: string;
    }
  }
}

export type Embedder = (texts: string[]) => Promise<number[][]>;

/** Refuse anything but one 1,024-number vector per text, whatever the source. */
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`The embedding model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expected} texts.`);
  }
  vectors.forEach((v, i) => {
    if (!Array.isArray(v) || v.length !== DIMENSIONS || v.some((n) => typeof n !== "number" || !Number.isFinite(n))) {
      const got = Array.isArray(v) ? v.length : typeof v;
      throw new Error(`Embedding ${i} has ${got} numbers, expected ${DIMENSIONS}. The column is vector(${DIMENSIONS}) and only bge-m3 fits.`);
    }
  });
  return vectors as number[][];
}

/** Embed through the Worker's AI binding. */
export function bindingEmbedder(ai: Ai): Embedder {
  return async (texts) => {
    const out = (await ai.run(EMBEDDING_MODEL, { text: texts })) as { data?: unknown };
    return checkVectors(out.data, texts.length);
  };
}

/** Embed through Workers AI's REST API, for scripts that run on a laptop. */
export function restEmbedder(accountId: string, token: string): Embedder {
  return async (texts) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: texts }),
    });
    const body = (await response.json()) as { success?: boolean; result?: { data?: unknown }; errors?: Array<{ message: string }> };
    if (!response.ok || !body.success) {
      throw new Error(`Workers AI refused the request (${response.status}): ${body.errors?.map((e) => e.message).join("; ") ?? "no detail"}`);
    }
    return checkVectors(body.result?.data, texts.length);
  };
}

// ------------------------------------------------------------ the test embedder

const STOPWORDS = new Set(
  "a an and are as at be but by can do does for from has have how i if in is it its me my no not of on or our so than that the their them then there these they this to up us was we what when which who will with would you your".split(" "),
);

/** A crude stem: pays, paying, paid-for and returned all lose their ending. */
function stem(w: string): string {
  let s = w;
  if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
  else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2);
  else if (s.length > 3 && s.endsWith("s")) s = s.slice(0, -1);
  // serve and served meet at "serv".
  return s.length > 3 && s.endsWith("e") ? s.slice(0, -1) : s;
}

/** Lowercase words, stemmed, small words and stopwords gone. */
export function wordsOf(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9%]+/g) ?? [])
    .map(stem)
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function hash(word: string, seed: number): number {
  let h = 2166136261 ^ seed;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Words hashed into 1,024 slots, normalised to length 1. The same text always
 * gives the same vector, and texts that share words get close vectors, which
 * is enough to test search, abstaining and isolation with no model. It does
 * not understand meaning, so its scores are lower than bge-m3's and it has
 * its own threshold below.
 */
export function testEmbed(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  for (const word of wordsOf(text)) {
    v[hash(word, 1) % DIMENSIONS] += hash(word, 2) % 2 === 0 ? 1 : -1;
  }
  const length = Math.sqrt(v.reduce((sum, n) => sum + n * n, 0));
  return length === 0 ? v.map((_, i) => (i === 0 ? 1 : 0)) : v.map((n) => n / length);
}

export const testEmbedder: Embedder = async (texts) => checkVectors(texts.map(testEmbed), texts.length);

// ------------------------------------------------------------------- choosing

/**
 * Lowest cosine similarity (1 minus the distance) a passage may have to count
 * as an answer. Below it, the search abstains. Chosen on the question set
 * (evals/retrieval.json, NOTES.md), not by feel: bge-m3's value comes from
 * the real run, the test embedder's from the CI run.
 */
export const THRESHOLDS = { model: 0.55, test: 0.25 } as const;
/** Products are matched on short descriptions, so their bar is a little lower. */
export const PRODUCT_THRESHOLDS = { model: 0.55, test: 0.2 } as const;

export interface Embedding {
  embed: Embedder;
  threshold: number;
  productThreshold: number;
}

export function embeddingFor(env: Pick<Env, "AI" | "EMBEDDER">): Embedding {
  return env.EMBEDDER === "test"
    ? { embed: testEmbedder, threshold: THRESHOLDS.test, productThreshold: PRODUCT_THRESHOLDS.test }
    : { embed: bindingEmbedder(env.AI), threshold: THRESHOLDS.model, productThreshold: PRODUCT_THRESHOLDS.model };
}

/** Texts in batches the model accepts, in order. */
export async function embedAll(embed: Embedder, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += MAX_BATCH) out.push(...(await embed(texts.slice(i, i + MAX_BATCH))));
  return out;
}
