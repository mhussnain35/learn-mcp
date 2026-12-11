import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { COMPARISONS, ComparisonSchema, compareDesigns } from "./compare";
import { withDb } from "./db";
import { QUESTIONS, QuestionSchema, answerQuestion, latestYear } from "./sales";
import { TableSchema, describeSchema, schemaText } from "./schema";

/** Roles a user can hold in a company. */
export type CompanyRole = "admin" | "member";

/**
 * Who is calling, resolved once per request by src/index.ts: the user and
 * company come from the verified access token, the role from D1. Tools never
 * take any of these as input.
 */
export interface Caller {
  userId: string;
  orgId: string;
  role: CompanyRole;
}

const CompanyMemberSchema = z.object({
  userId: z.string(),
  name: z.string(),
  email: z.string(),
  role: z.string(),
  joinedAt: z.string(),
});

type CompanyMember = z.infer<typeof CompanyMemberSchema>;

export interface CreateServerOptions {
  caller: Caller;
  databaseUrl?: string;
  authDb?: D1Database;
}

/** Members of one company, read from the Better Auth tables in D1. */
async function listCompanyMembers(
  db: D1Database,
  orgId: string,
): Promise<CompanyMember[]> {
  const { results } = await db
    .prepare(
      `SELECT m."userId" AS userId, u."name" AS name, u."email" AS email,
              m."role" AS role, m."createdAt" AS joinedAt
         FROM "member" m JOIN "user" u ON u."id" = m."userId"
        WHERE m."organizationId" = ?
        ORDER BY m."createdAt" ASC`,
    )
    .bind(orgId)
    .all<{ userId: string; name: string; email: string; role: string; joinedAt: string | number }>();
  return results.map((r) => ({
    ...r,
    joinedAt: new Date(r.joinedAt).toISOString(),
  }));
}

/**
 * Create a fresh stateless McpServer for one request. Business data lives in
 * Neon Postgres; every tool is read-only and runs fixed SQL scoped to the
 * caller's company. Admins also get list_company_members (from D1).
 */
export function createServer(options: CreateServerOptions): McpServer {
  const databaseUrl = options.databaseUrl ?? env.DATABASE_URL;
  const authDb = options.authDb ?? env.AUTH_DB;
  const { caller } = options;

  const server = new McpServer({ name: "learn-mcp-step-05", version: "0.1.0" });

  const readOnly = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  } as const;

  server.registerTool(
    "describe_schema",
    {
      title: "Describe Sales Schema",
      description:
        "Describe Stockroom's sales database: its tables (customers, categories, products, orders, order_items), their columns, primary keys, foreign keys and constraints. Use this to explain how the data is organized or how the tables relate, before or instead of answering a business question.",
      inputSchema: z.object({}),
      outputSchema: z.object({ tables: z.array(TableSchema) }),
      annotations: { title: "Describe Sales Schema", ...readOnly },
    },
    async () => {
      const tables = await withDb(databaseUrl, describeSchema);
      return {
        content: [{ type: "text", text: schemaText(tables) }],
        structuredContent: { tables },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer Sales Question",
      description: [
        "Answer one of ten fixed sales questions from your company's data. Pick the question that matches what the user asked; this tool does not take free-form questions or SQL.",
        ...Object.entries(QUESTIONS).map(([name, about]) => `- ${name}: ${about}`),
        "Amounts are in PKR, before sales tax unless the column says gst.",
      ].join("\n"),
      inputSchema: z.object({
        question: QuestionSchema.describe("Which question to answer."),
        year: z
          .number()
          .int()
          .min(2000)
          .max(2100)
          .optional()
          .describe("Calendar year to look at. Defaults to the latest year with orders."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(50)
          .default(10)
          .describe("Maximum rows to return (1-50, default 10)."),
      }),
      outputSchema: z.object({
        question: QuestionSchema,
        year: z.number().int().nullable(),
        rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
      }),
      annotations: { title: "Answer Sales Question", ...readOnly },
    },
    async ({ question, year, limit }) =>
      withDb(databaseUrl, async (client) => {
        const useYear = year ?? (await latestYear(client, caller.orgId));
        if (useYear === null) {
          return {
            content: [
              {
                type: "text",
                text: "Your company has no sales data yet. An admin can load the demo data with `npm run db:seed -- <company-id>`.",
              },
            ],
            structuredContent: { question, year: null, rows: [] },
          };
        }
        const rows = await answerQuestion(client, caller.orgId, question, useYear, limit);
        const text = [
          `${question} for ${useYear} (${rows.length} row(s)):`,
          ...rows.map((r) => `- ${Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(", ")}`),
        ].join("\n");
        return {
          content: [{ type: "text", text }],
          structuredContent: { question, year: useYear, rows },
        };
      }),
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare Flat vs Normalized Design",
      description: [
        "Ask the same thing of the original flat sales spreadsheet (one row per order line, the demo import) and of the normalized tables, and report the differences and anomalies. Use this when the user asks why the spreadsheet was a problem, why numbers or details disagree, or what normalization fixed.",
        ...Object.entries(COMPARISONS).map(([name, about]) => `- ${name}: ${about}`),
      ].join("\n"),
      inputSchema: z.object({
        comparison: ComparisonSchema.describe("What to compare."),
      }),
      outputSchema: z.object({
        comparison: ComparisonSchema,
        flat: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
        normalized: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
        findings: z.array(z.string()),
      }),
      annotations: { title: "Compare Flat vs Normalized Design", ...readOnly },
    },
    async ({ comparison }) =>
      withDb(databaseUrl, async (client) => {
        const result = await compareDesigns(client, caller.orgId, comparison);
        const text = [
          `${comparison}:`,
          ...result.findings.map((f) => `- ${f}`),
          `Spreadsheet rows: ${result.flat.length}. Normalized rows for your company: ${result.normalized.length}.`,
        ].join("\n");
        return {
          content: [{ type: "text", text }],
          structuredContent: { comparison, ...result },
        };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List Company Members",
      description:
        "List the people in your current company with their role (admin or member) and join date. Admins only: members get a permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(CompanyMemberSchema),
      }),
      annotations: { title: "List Company Members", ...readOnly },
    },
    async () => {
      if (caller.role !== "admin") {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: list_company_members is for company admins only. Your role in this company is member. Ask an admin if you need the member list.",
            },
          ],
        };
      }

      const members = await listCompanyMembers(authDb, caller.orgId);
      const lines = [
        `${members.length} member(s) in your company:`,
        ...members.map((m) => `- ${m.name} <${m.email}> (${m.role}), joined ${m.joinedAt}`),
      ];
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: { members },
      };
    },
  );

  return server;
}
