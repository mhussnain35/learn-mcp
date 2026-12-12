/**
 * The SQL behind list_orders, get_sales_summary and create_order. Every query
 * takes the caller's company as $1 and filters on org_id, even though
 * row-level security filters again: the WHERE clause is the first guard, the
 * policy is the second (test/rls.test.ts checks both).
 */
import type { Client } from "pg";
import { z } from "zod";
import { notFound, ToolError } from "./tenant";

const LINE_REVENUE = "oi.quantity * oi.unit_price";

// ---------------------------------------------------------------- list_orders

export const OrderRowSchema = z.object({
  orderId: z.string(),
  orderDate: z.string(),
  customerId: z.string(),
  customer: z.string(),
  lines: z.number().int(),
  units: z.number().int(),
  total: z.number(),
});
export type OrderRow = z.infer<typeof OrderRowSchema>;

export interface ListOrdersInput {
  from?: string;
  to?: string;
  customer?: string;
  product?: string;
  cursor?: string;
  limit: number;
}

export interface ListOrdersResult {
  orders: OrderRow[];
  nextCursor: string | null;
  matching: { orders: number; revenue: number };
}

/** The cursor is the last row's sort key, so the next page starts after it. */
const CursorSchema = z.object({ d: z.iso.date(), id: z.string().min(1).max(64) });

function encodeCursor(row: OrderRow): string {
  return btoa(JSON.stringify({ d: row.orderDate, id: row.orderId }));
}

function decodeCursor(cursor: string): z.infer<typeof CursorSchema> {
  try {
    return CursorSchema.parse(JSON.parse(atob(cursor)));
  } catch {
    throw new ToolError("That cursor isn't valid. Call list_orders again without a cursor to start from the newest orders.");
  }
}

// A customer or product filter matches its ID exactly or its name in part,
// so the model can pass either. strpos avoids LIKE's % and _ wildcards.
const FILTERS = `
       o.org_id = $1
   AND ($2::date IS NULL OR o.order_date >= $2::date)
   AND ($3::date IS NULL OR o.order_date <= $3::date)
   AND ($4::text IS NULL OR o.customer_id = $4 OR strpos(lower(cu.name), lower($4)) > 0)
   AND ($5::text IS NULL OR EXISTS (
         SELECT 1 FROM order_items fi
           JOIN products fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
          WHERE fi.org_id = o.org_id AND fi.order_id = o.order_id
            AND (fp.product_id = $5 OR strpos(lower(fp.name), lower($5)) > 0)))`;

export const LIST_ORDERS_SQL = `
  SELECT o.order_id, o.order_date::text AS order_date, cu.customer_id, cu.name AS customer,
         count(*)::int AS lines, sum(oi.quantity)::int AS units,
         round(sum(${LINE_REVENUE}), 2)::float8 AS total
    FROM orders o
    JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
   WHERE ${FILTERS}
     AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
   GROUP BY o.order_id, o.order_date, cu.customer_id, cu.name
   ORDER BY o.order_date DESC, o.order_id DESC
   LIMIT $8`;

export const COUNT_ORDERS_SQL = `
  SELECT count(DISTINCT o.order_id)::int AS orders,
         coalesce(round(sum(${LINE_REVENUE}), 2), 0)::float8 AS revenue
    FROM orders o
    JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
   WHERE ${FILTERS}`;

export async function listOrders(tx: Client, orgId: string, input: ListOrdersInput): Promise<ListOrdersResult> {
  const after = input.cursor ? decodeCursor(input.cursor) : null;
  const filters = [orgId, input.from ?? null, input.to ?? null, input.customer ?? null, input.product ?? null];

  // One extra row tells us whether there is another page.
  const { rows } = await tx.query<{
    order_id: string; order_date: string; customer_id: string; customer: string;
    lines: number; units: number; total: number;
  }>(LIST_ORDERS_SQL, [...filters, after?.d ?? null, after?.id ?? null, input.limit + 1]);

  const orders = rows.slice(0, input.limit).map((r) => ({
    orderId: r.order_id,
    orderDate: r.order_date,
    customerId: r.customer_id,
    customer: r.customer,
    lines: r.lines,
    units: r.units,
    total: r.total,
  }));
  const nextCursor = rows.length > input.limit ? encodeCursor(orders[orders.length - 1]) : null;

  const counted = await tx.query<{ orders: number; revenue: number }>(COUNT_ORDERS_SQL, filters);
  return { orders, nextCursor, matching: counted.rows[0] };
}

// ---------------------------------------------------------- get_sales_summary

export const GROUPINGS = ["month", "product", "customer"] as const;
export type Grouping = (typeof GROUPINGS)[number];

export const SummaryRowSchema = z.object({
  key: z.string(),
  label: z.string(),
  orders: z.number().int(),
  units: z.number().int(),
  revenue: z.number(),
});
export type SummaryRow = z.infer<typeof SummaryRowSchema>;

// $1 = org_id, $2 = from, $3 = to, $4 = row limit. One fixed query per
// grouping, so the model picks a name and never shapes the SQL.
const RANGE = `o.org_id = $1
   AND ($2::date IS NULL OR o.order_date >= $2::date)
   AND ($3::date IS NULL OR o.order_date <= $3::date)`;

export const SUMMARY_SQL: Record<Grouping, string> = {
  month: `
    SELECT to_char(o.order_date, 'YYYY-MM') AS key, to_char(o.order_date, 'Mon YYYY') AS label,
           count(DISTINCT o.order_id)::int AS orders, sum(oi.quantity)::int AS units,
           round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE ${RANGE}
     GROUP BY 1, 2 ORDER BY 1
     LIMIT $4`,
  product: `
    SELECT p.product_id AS key, p.name AS label,
           count(DISTINCT o.order_id)::int AS orders, sum(oi.quantity)::int AS units,
           round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
      FROM orders o
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
      JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
     WHERE ${RANGE}
     GROUP BY p.product_id, p.name ORDER BY revenue DESC, label
     LIMIT $4`,
  customer: `
    SELECT cu.customer_id AS key, cu.name AS label,
           count(DISTINCT o.order_id)::int AS orders, sum(oi.quantity)::int AS units,
           round(sum(${LINE_REVENUE}), 2)::float8 AS revenue
      FROM orders o
      JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
     WHERE ${RANGE}
     GROUP BY cu.customer_id, cu.name ORDER BY revenue DESC, label
     LIMIT $4`,
};

export async function salesSummary(
  tx: Client,
  orgId: string,
  groupBy: Grouping,
  range: { from?: string; to?: string },
  limit: number,
): Promise<SummaryRow[]> {
  const { rows } = await tx.query<SummaryRow>(SUMMARY_SQL[groupBy], [orgId, range.from ?? null, range.to ?? null, limit]);
  return rows;
}

// --------------------------------------------------------------- create_order

export const NewOrderItemSchema = z.object({
  product_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).describe("Product ID, like prd_004 (from list_orders or get_sales_summary)."),
  quantity: z.number().int().min(1).max(1000).describe("Units ordered (1-1000)."),
});

export interface NewOrder {
  customer_id: string;
  order_date: string;
  items: Array<z.infer<typeof NewOrderItemSchema>>;
}

export const CreatedOrderSchema = z.object({
  orderId: z.string(),
  orderDate: z.string(),
  customerId: z.string(),
  customer: z.string(),
  items: z.array(z.object({
    productId: z.string(),
    product: z.string(),
    quantity: z.number().int(),
    unitPrice: z.number(),
    lineTotal: z.number(),
  })),
  total: z.number(),
});
export type CreatedOrder = z.infer<typeof CreatedOrderSchema>;

/** SO-<year>-<6 random letters and digits>. Random, so two calls can't race for a number. */
function newOrderId(orderDate: string): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O or 1/I
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  const suffix = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
  return `SO-${orderDate.slice(0, 4)}-${suffix}`;
}

/** An order that is already saved, in the shape create_order returns, or null. */
async function savedOrder(tx: Client, orgId: string, orderId: string): Promise<CreatedOrder | null> {
  const head = await tx.query<{ order_date: string; customer_id: string; customer: string }>(
    `SELECT o.order_date::text AS order_date, o.customer_id, c.name AS customer
       FROM orders o JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      WHERE o.org_id = $1 AND o.order_id = $2`,
    [orgId, orderId],
  );
  if (head.rowCount === 0) return null;
  const lines = await tx.query<{ product_id: string; name: string; quantity: number; unit_price: string }>(
    `SELECT i.product_id, p.name, i.quantity, i.unit_price::text AS unit_price
       FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE i.org_id = $1 AND i.order_id = $2 ORDER BY i.product_id`,
    [orgId, orderId],
  );
  const items = lines.rows.map((l) => {
    const unitPrice = Number(l.unit_price);
    return {
      productId: l.product_id,
      product: l.name,
      quantity: Number(l.quantity),
      unitPrice,
      lineTotal: Math.round(unitPrice * Number(l.quantity) * 100) / 100,
    };
  });
  return {
    orderId,
    orderDate: head.rows[0].order_date,
    customerId: head.rows[0].customer_id,
    customer: head.rows[0].customer,
    items,
    total: Math.round(items.reduce((t, i) => t + i.lineTotal, 0) * 100) / 100,
  };
}

/**
 * Runs inside forTenant's transaction, so the order and all its lines are
 * saved together or not at all.
 */
export async function createOrder(tx: Client, orgId: string, order: NewOrder, fixedOrderId?: string): Promise<CreatedOrder> {
  // A retry of the same draft (step 11) asks for the same order ID. If that
  // order is already saved, return it instead of creating a second one.
  if (fixedOrderId) {
    const saved = await savedOrder(tx, orgId, fixedOrderId);
    if (saved) return saved;
  }
  const customer = await tx.query<{ customer_id: string; name: string }>(
    "SELECT customer_id, name FROM customers WHERE org_id = $1 AND customer_id = $2",
    [orgId, order.customer_id],
  );
  // Same answer for a customer that doesn't exist and one in another company.
  if (customer.rowCount === 0) throw notFound("Customer", [order.customer_id]);

  const ids = order.items.map((i) => i.product_id);
  const products = await tx.query<{ product_id: string; name: string; list_price: string }>(
    "SELECT product_id, name, list_price::text AS list_price FROM products WHERE org_id = $1 AND product_id = ANY($2::text[])",
    [orgId, ids],
  );
  const byId = new Map(products.rows.map((p) => [p.product_id, p]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw notFound("Product", missing);

  const orderId = fixedOrderId ?? newOrderId(order.order_date);
  await tx.query(
    "INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, $4)",
    [orgId, orderId, order.customer_id, order.order_date],
  );
  // unit_price copies today's list price: the price at the time of sale,
  // which must not change when the catalog price does (step 5's design).
  await tx.query(
    `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
     SELECT $1, $2, p.product_id, i.quantity, p.list_price
       FROM unnest($3::text[], $4::int[]) AS i(product_id, quantity)
       JOIN products p ON p.org_id = $1 AND p.product_id = i.product_id`,
    [orgId, orderId, ids, order.items.map((i) => i.quantity)],
  );

  const items = order.items.map((i) => {
    const p = byId.get(i.product_id)!;
    const unitPrice = Number(p.list_price);
    return {
      productId: p.product_id,
      product: p.name,
      quantity: i.quantity,
      unitPrice,
      lineTotal: Math.round(unitPrice * i.quantity * 100) / 100,
    };
  });
  return {
    orderId,
    orderDate: order.order_date,
    customerId: order.customer_id,
    customer: customer.rows[0].name,
    items,
    total: Math.round(items.reduce((t, i) => t + i.lineTotal, 0) * 100) / 100,
  };
}

// ------------------------------------------------------------ show_order_form

export const OrderFormOptionsSchema = z.object({
  customers: z.array(z.object({ id: z.string(), name: z.string(), city: z.string() })),
  products: z.array(z.object({ id: z.string(), name: z.string(), price: z.number() })),
});
export type OrderFormOptions = z.infer<typeof OrderFormOptionsSchema>;

/** The customers and products the order form offers: this company's own, and nothing else. */
export async function orderFormOptions(tx: Client, orgId: string): Promise<OrderFormOptions> {
  const customers = await tx.query(
    "SELECT customer_id, name, city FROM customers WHERE org_id = $1 ORDER BY name LIMIT 200",
    [orgId],
  );
  const products = await tx.query(
    "SELECT product_id, name, list_price FROM products WHERE org_id = $1 ORDER BY name LIMIT 200",
    [orgId],
  );
  return {
    customers: customers.rows.map((r) => ({ id: r.customer_id, name: r.name, city: r.city })),
    products: products.rows.map((r) => ({ id: r.product_id, name: r.name, price: Number(r.list_price) })),
  };
}
