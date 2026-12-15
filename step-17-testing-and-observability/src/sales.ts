/**
 * The fixed SQL behind the sales tools. The model picks a question by name and
 * may set a year and a row limit; it never sends SQL. Every query is
 * parameterized, and $1 is always the caller's company, so a question can only
 * ever read that company's rows.
 */
import type { Client } from "pg";
import { z } from "zod";

export const QUESTIONS = {
  monthly_revenue: "Revenue and number of orders for each month of the year.",
  top_products: "Products that brought in the most revenue.",
  best_selling_products: "Products that sold the most units.",
  slow_moving_products: "Products that sold the fewest units, including ones that didn't sell.",
  top_customers: "Customers who spent the most.",
  inactive_customers: "Customers with no order in the last 90 days of data.",
  revenue_by_category: "Revenue and sales tax (GST) for each product category.",
  revenue_by_city: "Revenue by customer city.",
  average_order_value: "Number of orders, total revenue and average order value for the year.",
  price_changes: "Products sold at more than one price during the year, with the lowest and highest price.",
} as const;

export type QuestionName = keyof typeof QUESTIONS;
export const QuestionSchema = z.enum(Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]]);

// Revenue is quantity x the price at the time of sale, before tax.
const LINE_REVENUE = "oi.quantity * oi.unit_price";

// $1 = org_id, $2 = year, $3 = row limit
const SQL: Record<QuestionName, string> = {
  monthly_revenue: `
    SELECT to_char(o.order_date, 'YYYY-MM') AS month,
           count(DISTINCT o.order_id)::int AS orders,
           round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2
     GROUP BY 1 ORDER BY 1
     LIMIT $3`,
  top_products: `
    SELECT p.name AS product, c.name AS category,
           round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
      FROM order_items oi
      JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE oi.org_id = $1 AND extract(year FROM o.order_date) = $2
     GROUP BY p.name, c.name ORDER BY revenue DESC, product
     LIMIT $3`,
  best_selling_products: `
    SELECT p.name AS product, sum(oi.quantity)::int AS units_sold
      FROM order_items oi
      JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
     WHERE oi.org_id = $1 AND extract(year FROM o.order_date) = $2
     GROUP BY p.name ORDER BY units_sold DESC, product
     LIMIT $3`,
  slow_moving_products: `
    SELECT p.name AS product, coalesce(sum(s.quantity), 0)::int AS units_sold
      FROM products p
      LEFT JOIN (
        SELECT oi.org_id, oi.product_id, oi.quantity
          FROM order_items oi
          JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
         WHERE extract(year FROM o.order_date) = $2
      ) s ON s.org_id = p.org_id AND s.product_id = p.product_id
     WHERE p.org_id = $1
     GROUP BY p.name ORDER BY units_sold ASC, product
     LIMIT $3`,
  top_customers: `
    SELECT cu.name AS customer, cu.city,
           count(DISTINCT o.order_id)::int AS orders,
           round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
      FROM orders o
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2
     GROUP BY cu.name, cu.city ORDER BY revenue DESC, customer
     LIMIT $3`,
  inactive_customers: `
    WITH last_order AS (
      SELECT customer_id, max(order_date) AS last_order_date
        FROM orders WHERE org_id = $1 AND extract(year FROM order_date) <= $2
       GROUP BY customer_id
    ), cutoff AS (
      SELECT max(last_order_date) - 90 AS day FROM last_order
    )
    SELECT cu.name AS customer, cu.city, l.last_order_date::text AS last_order_date
      FROM last_order l
      JOIN customers cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
     WHERE l.last_order_date < (SELECT day FROM cutoff)
     ORDER BY l.last_order_date
     LIMIT $3`,
  revenue_by_category: `
    SELECT c.name AS category, c.gst_rate::float8 AS gst_rate,
           round(sum(${LINE_REVENUE}), 2)::float8 AS revenue,
           round(sum(${LINE_REVENUE} * c.gst_rate), 2)::float8 AS gst
      FROM order_items oi
      JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
      JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE oi.org_id = $1 AND extract(year FROM o.order_date) = $2
     GROUP BY c.name, c.gst_rate ORDER BY revenue DESC
     LIMIT $3`,
  revenue_by_city: `
    SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers,
           round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
      FROM orders o
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2
     GROUP BY cu.city ORDER BY revenue DESC
     LIMIT $3`,
  average_order_value: `
    SELECT count(*)::int AS orders,
           round(coalesce(sum(t.total), 0), 2)::float8 AS revenue,
           round(coalesce(avg(t.total), 0), 2)::float8 AS average_order_value
      FROM (
        SELECT o.order_id, sum(${LINE_REVENUE}) AS total
          FROM orders o
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
         WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2
         GROUP BY o.order_id
      ) t
     LIMIT $3`,
  price_changes: `
    SELECT p.name AS product, p.list_price::float8 AS current_list_price,
           min(oi.unit_price)::float8 AS lowest_sale_price,
           max(oi.unit_price)::float8 AS highest_sale_price
      FROM order_items oi
      JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
     WHERE oi.org_id = $1 AND extract(year FROM o.order_date) = $2
     GROUP BY p.name, p.list_price
    HAVING min(oi.unit_price) <> max(oi.unit_price)
     ORDER BY product
     LIMIT $3`,
};

export type Row = Record<string, string | number | null>;

/** The latest year with orders for this company, or null if it has none. */
export async function latestYear(client: Client, orgId: string): Promise<number | null> {
  const { rows } = await client.query<{ year: number | null }>(
    `SELECT extract(year FROM max(order_date))::int AS year FROM orders WHERE org_id = $1`,
    [orgId],
  );
  return rows[0]?.year ?? null;
}

export async function answerQuestion(
  client: Client,
  orgId: string,
  question: QuestionName,
  year: number,
  limit: number,
): Promise<Row[]> {
  const { rows } = await client.query<Row>(SQL[question], [orgId, year, limit]);
  return rows;
}
