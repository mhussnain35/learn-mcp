/**
 * describe_schema: reads the live design from Postgres's own catalog, so the
 * answer always matches what the migrations created.
 */
import type { Client } from "pg";
import { z } from "zod";

export const BUSINESS_TABLES = ["customers", "categories", "products", "orders", "order_items"] as const;

const ABOUT: Record<(typeof BUSINESS_TABLES)[number], string> = {
  customers: "One row per customer of a company. Name, email and city are stored once here.",
  categories: "Product categories and the sales tax (GST) rate that applies to each.",
  products: "The catalog: each product's name, category and current list price.",
  orders: "One row per order: which customer and on what date.",
  order_items: "One row per product on an order, with the quantity and the price at the time of sale.",
};

export const TableSchema = z.object({
  name: z.string(),
  about: z.string(),
  columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
  primaryKey: z.array(z.string()),
  foreignKeys: z.array(
    z.object({ columns: z.array(z.string()), referencesTable: z.string(), referencesColumns: z.array(z.string()) }),
  ),
  unique: z.array(z.array(z.string())),
  checks: z.array(z.string()),
});
export type TableInfo = z.infer<typeof TableSchema>;

export async function describeSchema(client: Client): Promise<TableInfo[]> {
  const columns = await client.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
    `SELECT table_name, column_name, data_type, is_nullable
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY($1)
      ORDER BY table_name, ordinal_position`,
    [BUSINESS_TABLES],
  );

  // conkey/confkey are column numbers; turn them into names in order.
  const constraints = await client.query<{
    table_name: string; contype: string; cols: string[]; ref_table: string | null; ref_cols: string[] | null; def: string;
  }>(
    `SELECT cl.relname AS table_name, c.contype,
            ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, i)
                    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.i) AS cols,
            rc.relname AS ref_table,
            CASE WHEN c.confkey IS NULL THEN NULL ELSE
              ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, i)
                      JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.i) END AS ref_cols,
            pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c
       JOIN pg_class cl ON cl.oid = c.conrelid
       JOIN pg_namespace ns ON ns.oid = cl.relnamespace
       LEFT JOIN pg_class rc ON rc.oid = c.confrelid
      WHERE ns.nspname = 'public' AND cl.relname = ANY($1)
      ORDER BY cl.relname, c.contype, c.conname`,
    [BUSINESS_TABLES],
  );

  return BUSINESS_TABLES.map((name) => {
    const own = constraints.rows.filter((c) => c.table_name === name);
    return {
      name,
      about: ABOUT[name],
      columns: columns.rows
        .filter((c) => c.table_name === name)
        .map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === "YES" })),
      primaryKey: own.find((c) => c.contype === "p")?.cols ?? [],
      foreignKeys: own
        .filter((c) => c.contype === "f")
        .map((c) => ({ columns: c.cols, referencesTable: c.ref_table ?? "", referencesColumns: c.ref_cols ?? [] })),
      unique: own.filter((c) => c.contype === "u").map((c) => c.cols),
      checks: own.filter((c) => c.contype === "c").map((c) => c.def),
    };
  });
}

export function schemaText(tables: TableInfo[]): string {
  return tables
    .map((t) => {
      const lines = [
        `${t.name}: ${t.about}`,
        `  columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}`,
        `  primary key: (${t.primaryKey.join(", ")})`,
        ...t.foreignKeys.map((f) => `  foreign key: (${f.columns.join(", ")}) -> ${f.referencesTable} (${f.referencesColumns.join(", ")})`),
        ...t.unique.map((u) => `  unique: (${u.join(", ")})`),
        ...t.checks.map((c) => `  ${c}`),
      ];
      return lines.join("\n");
    })
    .join("\n\n");
}
