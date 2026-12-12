/**
 * The SQL and rules behind search_sales_policy, find_products and
 * add_policy_document. Like orders.ts, every query takes the caller's company
 * as $1 and filters on org_id itself, even though forced row-level security
 * filters again (test/rls.test.ts and test/search.test.ts check both).
 *
 * A vector goes to Postgres as text, '[0.1,0.2,...]', cast with ::vector.
 */
import type { Client } from "pg";
import { z } from "zod";
import { ToolError } from "./tenant.ts";

export function vectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

// ------------------------------------------------------------ splitting rules

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_RULES = 60;
export const MAX_RULE_CHARS = 1_500;

export interface Rule {
  /** The line of the document the rule starts on: the citation. */
  line: number;
  content: string;
}

/**
 * One passage per rule. A rule is a numbered line ("3. ..." or "3) ..."); an
 * indented or unnumbered line after it continues it. Headings and blank lines
 * aren't passages. The line number is the rule's own line in the document, so
 * a person can open the document and find it.
 */
export function splitRules(text: string): Rule[] {
  if (text.length > MAX_DOCUMENT_CHARS) {
    throw new ToolError(`That document is too large (${text.length} characters, the limit is ${MAX_DOCUMENT_CHARS}). Split it into smaller documents.`);
  }
  const rules: Rule[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return;
    const numbered = /^\d{1,3}[.)]\s+(.*)$/.exec(line);
    if (numbered) {
      rules.push({ line: index + 1, content: numbered[1].trim() });
    } else if (rules.length > 0) {
      rules[rules.length - 1].content += ` ${line}`;
    }
  });
  if (rules.length === 0) throw new ToolError("No rules found. Write each rule on its own numbered line, like '1. Returns are accepted within 14 days.'");
  if (rules.length > MAX_RULES) throw new ToolError(`That document has ${rules.length} rules; the limit is ${MAX_RULES}. Split it into smaller documents.`);
  const long = rules.find((r) => r.content.length > MAX_RULE_CHARS);
  if (long) throw new ToolError(`The rule on line ${long.line} is ${long.content.length} characters; the limit is ${MAX_RULE_CHARS}. Split it into shorter rules.`);
  return rules;
}

/** The text that gets embedded: the rule with its document title, so "30 days" isn't alone. */
export function passageText(title: string, rule: Rule): string {
  return `${title}: ${rule.content}`;
}

// ------------------------------------------------------------- search results

export const PassageSchema = z.object({
  document: z.string().describe("Document ID, for the citation."),
  title: z.string(),
  line: z.number().int().describe("Line of the document the rule is on, for the citation."),
  text: z.string(),
  similarity: z.number().describe("Cosine similarity, 0 to 1. Higher is closer in meaning."),
});
export type Passage = z.infer<typeof PassageSchema>;

export const NEAREST_PASSAGES_SQL = `
  SELECT p.document_id AS document, d.title, p.line, p.content AS text,
         (1 - (p.embedding <=> $2::vector))::float8 AS similarity
    FROM policy_passages p
    JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
   WHERE p.org_id = $1
   ORDER BY p.embedding <=> $2::vector, p.document_id, p.line
   LIMIT $3`;

/** The closest passages in the company, best first, whatever their similarity. */
export async function nearestPassages(tx: Client, orgId: string, vector: number[], limit = 3): Promise<Passage[]> {
  const { rows } = await tx.query<Passage>(NEAREST_PASSAGES_SQL, [orgId, vectorLiteral(vector), limit]);
  return rows.map((r) => ({ ...r, similarity: Number(r.similarity) }));
}

export interface PolicyAnswer {
  abstained: boolean;
  passages: Passage[];
  message: string;
}

/** Keep passages at or above the threshold; with none left, abstain. */
export function decide(candidates: Passage[], threshold: number): PolicyAnswer {
  const passages = candidates.filter((c) => c.similarity >= threshold);
  if (passages.length === 0) {
    return {
      abstained: true,
      passages: [],
      message:
        "Nothing in this company's policy documents is close enough to the question. Tell the user plainly that the policies don't cover it, do not answer from general knowledge, and suggest asking a manager.",
    };
  }
  return {
    abstained: false,
    passages,
    message: "Answer only from these passages, and cite each one you use as document, line.",
  };
}

// ------------------------------------------------------------------- products

export const ProductMatchSchema = z.object({
  productId: z.string(),
  name: z.string(),
  category: z.string(),
  listPrice: z.number(),
  description: z.string(),
  similarity: z.number(),
});
export type ProductMatch = z.infer<typeof ProductMatchSchema>;

export const NEAREST_PRODUCTS_SQL = `
  SELECT p.product_id AS "productId", p.name, c.name AS category, p.list_price::float8 AS "listPrice",
         p.description, (1 - (p.description_embedding <=> $2::vector))::float8 AS similarity
    FROM products p
    JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
   WHERE p.org_id = $1 AND p.description_embedding IS NOT NULL
   ORDER BY p.description_embedding <=> $2::vector, p.product_id
   LIMIT $3`;

export async function nearestProducts(tx: Client, orgId: string, vector: number[], limit: number, threshold: number): Promise<ProductMatch[]> {
  const { rows } = await tx.query<ProductMatch>(NEAREST_PRODUCTS_SQL, [orgId, vectorLiteral(vector), limit]);
  return rows.map((r) => ({ ...r, similarity: Number(r.similarity) })).filter((r) => r.similarity >= threshold);
}

// ------------------------------------------------------------------ documents

export const DocumentIdSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, "Use lowercase letters, digits, dots, dashes or underscores, like 'returns' or 'credit-terms'.");

/** Replace a document and its passages in the caller's company, in this transaction. */
export async function replaceDocument(
  tx: Client,
  orgId: string,
  userId: string,
  documentId: string,
  title: string,
  rules: Rule[],
  vectors: number[][],
): Promise<void> {
  await tx.query("DELETE FROM policy_documents WHERE org_id = $1 AND document_id = $2", [orgId, documentId]);
  await tx.query(
    "INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, $2, $3, $4)",
    [orgId, documentId, title, userId],
  );
  for (const [i, rule] of rules.entries()) {
    await tx.query(
      "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $2, $3, $4, $5::vector)",
      [orgId, documentId, rule.line, rule.content, vectorLiteral(vectors[i])],
    );
  }
}
