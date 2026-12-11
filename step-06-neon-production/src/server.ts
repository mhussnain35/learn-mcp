import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import type { Client } from "pg";
import { z } from "zod";
import { COMPARISONS, ComparisonSchema, compareDesigns } from "./compare";
import {
  CreatedOrderSchema,
  GROUPINGS,
  NewOrderItemSchema,
  OrderRowSchema,
  SummaryRowSchema,
  createOrder,
  listOrders,
  salesSummary,
} from "./orders";
import { QUESTIONS, QuestionSchema, answerQuestion, latestYear } from "./sales";
import { TableSchema, describeSchema, schemaText } from "./schema";
import { ToolError, forTenant } from "./tenant";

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
  /** Defaults to the Hyperdrive binding's connection string. */
  connectionString?: string;
  authDb?: D1Database;
}

/** Turn a failed tool call into a result the model can read and recover from. */
function failed(error: unknown) {
  const text = error instanceof Error ? error.message : "Something went wrong. Try again.";
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

const Rows = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])));
const IsoDate = z.iso.date();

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
 * Neon Postgres, reached through Hyperdrive as the least-privilege connector
 * role. Every tool runs fixed SQL inside forTenant, so row-level security
 * scopes it to the caller's company. Admins also get list_company_members
 * (from D1).
 */
export function createServer(options: CreateServerOptions): McpServer {
  const connectionString = options.connectionString ?? env.HYPERDRIVE.connectionString;
  const authDb = options.authDb ?? env.AUTH_DB;
  const { caller } = options;
  // Every Neon query in this file goes through here: one transaction, this
  // caller's company, nothing else.
  const db = <T,>(work: (tx: Client) => Promise<T>) => forTenant(connectionString, caller.orgId, work);

  const server = new McpServer({ name: "learn-mcp-step-06", version: "0.1.0" });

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
      try {
        const tables = await db(describeSchema);
        return {
          content: [{ type: "text" as const, text: schemaText(tables) }],
          structuredContent: { tables },
        };
      } catch (error) {
        return failed(error);
      }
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
        rows: Rows,
      }),
      annotations: { title: "Answer Sales Question", ...readOnly },
    },
    async ({ question, year, limit }) =>
      db(async (client) => {
        const useYear = year ?? (await latestYear(client, caller.orgId));
        if (useYear === null) {
          return {
            content: [
              {
                type: "text" as const,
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
          content: [{ type: "text" as const, text }],
          structuredContent: { question, year: useYear, rows },
        };
      }).catch(failed),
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
        flat: Rows,
        normalized: Rows,
        findings: z.array(z.string()),
      }),
      annotations: { title: "Compare Flat vs Normalized Design", ...readOnly },
    },
    async ({ comparison }) =>
      db(async (client) => {
        const result = await compareDesigns(client, caller.orgId, comparison);
        const text = [
          `${comparison}:`,
          ...result.findings.map((f) => `- ${f}`),
          `Spreadsheet rows: ${result.flat.length}. Normalized rows for your company: ${result.normalized.length}.`,
        ].join("\n");
        return {
          content: [{ type: "text" as const, text }],
          structuredContent: { comparison, ...result },
        };
      }).catch(failed),
  );

  server.registerTool(
    "list_orders",
    {
      title: "List Orders",
      description: [
        "List your company's orders, newest first, one page at a time, with each order's customer, number of lines, units and total (PKR, before tax).",
        "Filter by date range, customer or product: customer and product match an ID exactly (cus_003, prd_004) or part of a name (\"karachi\", \"green tea\").",
        "Every page also reports how many orders match the filters in total and their revenue, so you can answer \"how many\" questions without paging.",
        "If nextCursor is not null there are more orders: pass it back as cursor, with the same filters, to get the next page. Only page further when the user asks for more.",
      ].join(" "),
      inputSchema: z.object({
        from: IsoDate.optional().describe("First order date to include, YYYY-MM-DD."),
        to: IsoDate.optional().describe("Last order date to include, YYYY-MM-DD."),
        customer: z.string().trim().min(1).max(100).optional().describe("Customer ID or part of the customer's name."),
        product: z.string().trim().min(1).max(100).optional().describe("Product ID or part of the product's name. Lists orders that include it."),
        cursor: z.string().max(200).optional().describe("nextCursor from the previous page. Leave out for the first page."),
        limit: z.number().int().min(1).max(50).default(20).describe("Orders per page (1-50, default 20)."),
      }),
      outputSchema: z.object({
        orders: z.array(OrderRowSchema),
        nextCursor: z.string().nullable(),
        matching: z.object({ orders: z.number().int(), revenue: z.number() }),
      }),
      annotations: { title: "List Orders", ...readOnly },
    },
    async (input) => {
      if (input.from && input.to && input.from > input.to) {
        return failed(new ToolError(`"from" (${input.from}) is after "to" (${input.to}). Swap them and try again.`));
      }
      return db(async (client) => {
        const result = await listOrders(client, caller.orgId, input);
        const text = [
          `${result.matching.orders} order(s) match, PKR ${result.matching.revenue.toLocaleString("en-US")} in total. Showing ${result.orders.length}:`,
          ...result.orders.map(
            (o) => `- ${o.orderId} on ${o.orderDate}: ${o.customer} (${o.customerId}), ${o.lines} line(s), ${o.units} unit(s), PKR ${o.total}`,
          ),
          result.nextCursor ? "More orders: call again with this cursor to see the next page." : "That's the last page.",
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: { ...result } };
      }).catch(failed);
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      title: "Sales Summary",
      description:
        "Total your company's sales (orders, units and revenue in PKR, before tax) grouped by month, product or customer, for an optional date range. Months come out in date order; products and customers come out highest revenue first. Use this for totals and rankings instead of paging through list_orders.",
      inputSchema: z.object({
        group_by: z.enum(GROUPINGS).describe("What to total by."),
        from: IsoDate.optional().describe("First order date to include, YYYY-MM-DD. Leave out for all time."),
        to: IsoDate.optional().describe("Last order date to include, YYYY-MM-DD. Leave out for all time."),
        limit: z.number().int().min(1).max(50).default(12).describe("Maximum rows (1-50, default 12)."),
      }),
      outputSchema: z.object({
        groupBy: z.enum(GROUPINGS),
        rows: z.array(SummaryRowSchema),
        total: z.object({ revenue: z.number(), units: z.number().int() }),
      }),
      annotations: { title: "Sales Summary", ...readOnly },
    },
    async ({ group_by, from, to, limit }) => {
      if (from && to && from > to) {
        return failed(new ToolError(`"from" (${from}) is after "to" (${to}). Swap them and try again.`));
      }
      return db(async (client) => {
        const rows = await salesSummary(client, caller.orgId, group_by, { from, to }, limit);
        const total = {
          revenue: Math.round(rows.reduce((t, r) => t + r.revenue, 0) * 100) / 100,
          units: rows.reduce((t, r) => t + r.units, 0),
        };
        const text = rows.length
          ? [
              `Sales by ${group_by}${from || to ? ` from ${from ?? "the start"} to ${to ?? "today"}` : ""} (${rows.length} row(s)):`,
              ...rows.map((r) => `- ${r.label} (${r.key}): ${r.orders} order(s), ${r.units} unit(s), PKR ${r.revenue}`),
              `Total of these rows: PKR ${total.revenue}, ${total.units} unit(s).`,
            ].join("\n")
          : "No sales in that range.";
        return { content: [{ type: "text" as const, text }], structuredContent: { groupBy: group_by, rows, total } };
      }).catch(failed);
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create Order",
      description: [
        "Record a new sales order for one of your company's customers. Each line's price is the product's current list price.",
        "Use customer and product IDs (cus_003, prd_004); find them with list_orders or get_sales_summary first if the user gave names.",
        "Confirm the customer, products and quantities with the user before calling: each call creates a new order.",
      ].join(" "),
      inputSchema: z.object({
        customer_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe("Customer ID, like cus_003."),
        order_date: IsoDate.optional().describe("Order date, YYYY-MM-DD. Defaults to today (UTC)."),
        items: z.array(NewOrderItemSchema).min(1).max(20).describe("1-20 lines, each a different product."),
      }),
      outputSchema: CreatedOrderSchema,
      annotations: {
        title: "Create Order",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customer_id, order_date, items }) => {
      const today = new Date().toISOString().slice(0, 10);
      const date = order_date ?? today;
      if (date > today) {
        return failed(new ToolError(`The order date ${date} is in the future. Use today (${today}) or an earlier date.`));
      }
      const seen = new Set<string>();
      const repeated = items.map((i) => i.product_id).filter((id) => seen.has(id) || !seen.add(id));
      if (repeated.length) {
        return failed(new ToolError(`Each product can appear once per order, but ${[...new Set(repeated)].join(", ")} appears more than once. Add the quantities together into one line.`));
      }
      return db(async (client) => {
        const order = await createOrder(client, caller.orgId, { customer_id, order_date: date, items });
        const text = [
          `Created order ${order.orderId} for ${order.customer} on ${order.orderDate}:`,
          ...order.items.map((i) => `- ${i.quantity} x ${i.product} at PKR ${i.unitPrice} = PKR ${i.lineTotal}`),
          `Total: PKR ${order.total} before tax.`,
        ].join("\n");
        return { content: [{ type: "text" as const, text }], structuredContent: order };
      }).catch(failed);
    },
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
              type: "text" as const,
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
        content: [{ type: "text" as const, text: lines.join("\n") }],
        structuredContent: { members },
      };
    },
  );

  return server;
}
