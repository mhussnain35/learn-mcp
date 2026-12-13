/**
 * compare_designs: asks the same thing of the original flat spreadsheet
 * (staging.flat_sales, the demo import every company starts from) and of the
 * caller's normalized tables, and reports where they disagree.
 */
import type { Client } from "pg";
import { z } from "zod";
import type { Row } from "./sales";

export const COMPARISONS = {
  customer_cities: "Each customer's city. The spreadsheet can hold two cities for one customer.",
  customer_names: "Each customer's name. The spreadsheet can spell one customer two ways.",
  revenue_by_category: "Total revenue per category. Cells holding two products break a simple total in the spreadsheet.",
  product_prices: "Each product's price. Sale prices differ on purpose; the catalog keeps one current price.",
} as const;

export type ComparisonName = keyof typeof COMPARISONS;
export const ComparisonSchema = z.enum(Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]]);

export interface Comparison {
  flat: Row[];
  normalized: Row[];
  findings: string[];
}

export async function compareDesigns(client: Client, orgId: string, which: ComparisonName): Promise<Comparison> {
  switch (which) {
    case "customer_cities":
    case "customer_names": {
      const field = which === "customer_cities" ? "city" : "name";
      const flatCol = which === "customer_cities" ? "customer_city" : "customer_name";
      const flat = await client.query<Row>(
        `SELECT customer_email AS email, string_agg(DISTINCT ${flatCol}, ' | ') AS ${field}_values,
                count(DISTINCT ${flatCol})::int AS distinct_values, count(*)::int AS rows
           FROM staging.flat_sales GROUP BY customer_email ORDER BY distinct_values DESC, email`,
      );
      const normalized = await client.query<Row>(
        `SELECT email, ${field} FROM customers WHERE org_id = $1 ORDER BY email`,
        [orgId],
      );
      const conflicts = flat.rows.filter((r) => Number(r.distinct_values) > 1);
      return {
        flat: flat.rows,
        normalized: normalized.rows,
        findings: [
          conflicts.length
            ? `Update anomaly: in the spreadsheet ${conflicts.length} customer(s) have more than one ${field}: ${conflicts.map((r) => `${r.email} (${r[`${field}_values`]})`).join("; ")}. Each order line carries its own copy, and only some copies were changed.`
            : `No customer has two values for ${field} in the spreadsheet.`,
          `In the normalized design each customer's ${field} is stored once, in customers, so every order reads the same value.`,
        ],
      };
    }
    case "revenue_by_category": {
      // The naive spreadsheet total: cells holding "A, B" can't be read as a
      // number, so those lines are skipped and the totals come out short.
      const flat = await client.query<Row>(
        `SELECT categories AS category,
                round(sum(CASE WHEN unit_prices ~ '^[0-9.]+$' AND quantities ~ '^[0-9]+$'
                               THEN unit_prices::numeric * quantities::int END), 2)::float8 AS revenue,
                count(*) FILTER (WHERE NOT (unit_prices ~ '^[0-9.]+$' AND quantities ~ '^[0-9]+$'))::int AS unreadable_rows
           FROM staging.flat_sales GROUP BY categories ORDER BY categories`,
      );
      const normalized = await client.query<Row>(
        `SELECT c.name AS category, round(sum(oi.quantity * oi.unit_price), 2)::float8 AS revenue
           FROM order_items oi
           JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
           JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
          WHERE oi.org_id = $1 GROUP BY c.name ORDER BY c.name`,
        [orgId],
      );
      const bad = flat.rows.filter((r) => String(r.category).includes(","));
      return {
        flat: flat.rows,
        normalized: normalized.rows,
        findings: [
          `1NF violation: ${bad.length} spreadsheet group(s) have several categories in one cell (${bad.map((r) => r.category).join("; ")}), so their revenue can't be added up by category.`,
          "In the normalized design every order line names one product, and every product one category, so each category total includes every sale.",
        ],
      };
    }
    case "product_prices": {
      const flat = await client.query<Row>(
        `SELECT product_names AS product, string_agg(DISTINCT unit_prices, ' | ') AS prices_seen
           FROM staging.flat_sales WHERE product_names NOT LIKE '%,%'
          GROUP BY product_names HAVING count(DISTINCT unit_prices) > 1 ORDER BY product`,
      );
      const normalized = await client.query<Row>(
        `SELECT p.name AS product, p.list_price::float8 AS list_price,
                string_agg(DISTINCT oi.unit_price::text, ' | ') AS sale_prices
           FROM products p
           JOIN order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.product_id
          WHERE p.org_id = $1
          GROUP BY p.name, p.list_price HAVING count(DISTINCT oi.unit_price) > 1 ORDER BY product`,
        [orgId],
      );
      return {
        flat: flat.rows,
        normalized: normalized.rows,
        findings: [
          "In the spreadsheet there is no single 'current price': each row only shows what that line was sold at.",
          "The normalized design keeps both on purpose: products.list_price is the price today, and order_items.unit_price is a deliberate copy of the price at the time of sale, so old orders keep their real totals when the catalog price changes.",
        ],
      };
    }
  }
}
