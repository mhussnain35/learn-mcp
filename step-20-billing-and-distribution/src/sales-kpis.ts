/**
 * The numbers behind get_sales_kpis and the KPI card. The model picks a named
 * period; it never sends dates or SQL. Periods are worked out from the
 * company's latest order date, not from today's date, so "last quarter" always
 * means the quarter before the one the data has reached. Every query reads
 * through salesSummary or a fixed statement whose $1 is the caller's company.
 */
import type { Client } from "pg";
import { z } from "zod";
import { salesSummary } from "./orders";

export const PERIODS = ["this_month", "last_month", "this_quarter", "last_quarter", "this_year", "all_time"] as const;
export type Period = (typeof PERIODS)[number];

export interface Range {
  key: Period;
  label: string;
  from: string | null;
  to: string | null;
  /** The period is not over yet: the latest order is before its last day. */
  partial: boolean;
  /** The period just before it, for the comparison. Null for all_time. */
  previous: { label: string; from: string; to: string } | null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const iso = (d: Date) => d.toISOString().slice(0, 10);
const monthStart = (y: number, m: number) => new Date(Date.UTC(y, m, 1));
const monthEnd = (y: number, m: number) => new Date(Date.UTC(y, m + 1, 0));

function span(y: number, m: number, months: number): { from: string; to: string } {
  return { from: iso(monthStart(y, m)), to: iso(monthEnd(y, m + months - 1)) };
}

/** Turn a period name into dates, counting from the company's latest order date (YYYY-MM-DD). */
export function resolvePeriod(period: Period, anchor: string): Range {
  const a = new Date(`${anchor}T00:00:00Z`);
  const y = a.getUTCFullYear();
  const m = a.getUTCMonth();
  const q = Math.floor(m / 3);
  const partialOf = (to: string) => anchor < to;

  if (period === "all_time") return { key: period, label: "All time", from: null, to: null, partial: false, previous: null };

  if (period === "this_month" || period === "last_month") {
    const idx = period === "this_month" ? m : m - 1;
    const d = new Date(Date.UTC(y, idx, 1));
    const cy = d.getUTCFullYear();
    const cm = d.getUTCMonth();
    const cur = span(cy, cm, 1);
    const prevD = new Date(Date.UTC(cy, cm - 1, 1));
    const prev = span(prevD.getUTCFullYear(), prevD.getUTCMonth(), 1);
    return {
      key: period,
      label: `${MONTHS[cm]} ${cy}`,
      ...cur,
      partial: partialOf(cur.to),
      previous: { label: `${MONTHS[prevD.getUTCMonth()]} ${prevD.getUTCFullYear()}`, ...prev },
    };
  }

  if (period === "this_quarter" || period === "last_quarter") {
    const idx = period === "this_quarter" ? q : q - 1;
    const d = new Date(Date.UTC(y, idx * 3, 1));
    const cy = d.getUTCFullYear();
    const cq = d.getUTCMonth() / 3;
    const cur = span(cy, cq * 3, 3);
    const prevD = new Date(Date.UTC(cy, cq * 3 - 3, 1));
    const pq = prevD.getUTCMonth() / 3;
    const prev = span(prevD.getUTCFullYear(), pq * 3, 3);
    return {
      key: period,
      label: `Q${cq + 1} ${cy}`,
      ...cur,
      partial: partialOf(cur.to),
      previous: { label: `Q${pq + 1} ${prevD.getUTCFullYear()}`, ...prev },
    };
  }

  // this_year
  const cur = span(y, 0, 12);
  return { key: period, label: String(y), ...cur, partial: partialOf(cur.to), previous: { label: String(y - 1), ...span(y - 1, 0, 12) } };
}

/**
 * Run-rate for the next quarter: the average of up to three full calendar
 * months before the anchor, times three. It is arithmetic on past sales, not a
 * prediction, and the card says so.
 */
export function runRate(
  monthly: Array<{ key: string; label: string; revenue: number }>,
): { basis: string; nextQuarterRevenue: number } | null {
  if (monthly.length === 0) return null;
  const total = monthly.reduce((t, r) => t + r.revenue, 0);
  const labels = monthly.length === 1 ? monthly[0].label : `${monthly[0].label} to ${monthly[monthly.length - 1].label}`;
  return {
    basis: `average of ${monthly.length} full month${monthly.length === 1 ? "" : "s"} (${labels}), times 3`,
    nextQuarterRevenue: Math.round((total / monthly.length) * 3 * 100) / 100,
  };
}

/** First and last day of the three full calendar months before the anchor's month, or including it if it is over. */
export function forecastWindow(anchor: string): { from: string; to: string } {
  const a = new Date(`${anchor}T00:00:00Z`);
  const y = a.getUTCFullYear();
  const m = a.getUTCMonth();
  const endsMonth = anchor >= iso(monthEnd(y, m));
  const last = endsMonth ? m : m - 1;
  const first = new Date(Date.UTC(y, last - 2, 1));
  return { from: iso(first), to: iso(monthEnd(y, last)) };
}

export const KpisSchema = z.object({
  period: z.object({
    key: z.enum(PERIODS),
    label: z.string(),
    from: z.string().nullable(),
    to: z.string().nullable(),
    partial: z.boolean(),
  }),
  revenue: z.number(),
  orders: z.number().int(),
  units: z.number().int(),
  averageOrderValue: z.number(),
  previous: z.object({ label: z.string(), revenue: z.number(), orders: z.number().int() }).nullable(),
  revenueChangePercent: z.number().nullable(),
  topCustomer: z.object({ name: z.string(), revenue: z.number() }).nullable(),
  topProduct: z.object({ name: z.string(), revenue: z.number() }).nullable(),
  trend: z.array(z.object({ label: z.string(), revenue: z.number() })),
  forecast: z.object({ basis: z.string(), nextQuarterRevenue: z.number() }).nullable(),
  pendingImports: z.number().int(),
  draft: z.object({ lines: z.number().int(), units: z.number().int() }).nullable(),
});
export type Kpis = z.infer<typeof KpisSchema>;

// $1 = org_id, $2 = from, $3 = to
const TOTALS_SQL = `
  SELECT count(DISTINCT o.order_id)::int AS orders,
         coalesce(sum(oi.quantity), 0)::int AS units,
         round(coalesce(sum(oi.quantity * oi.unit_price), 0), 2)::float8 AS revenue
    FROM orders o
    JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
   WHERE o.org_id = $1
     AND ($2::date IS NULL OR o.order_date >= $2::date)
     AND ($3::date IS NULL OR o.order_date <= $3::date)`;

const ANCHOR_SQL = `SELECT max(order_date)::text AS anchor FROM orders WHERE org_id = $1`;

// An import is pending while it has fewer handled rows than it has CSV rows and was not refused.
const PENDING_IMPORTS_SQL = `
  SELECT count(*)::int AS pending
    FROM imports i
   WHERE i.org_id = $1
     AND i.refusal_reason IS NULL
     AND (SELECT count(*) FROM import_rows r WHERE r.org_id = i.org_id AND r.import_id = i.import_id) < i.total_rows`;

async function totals(tx: Client, orgId: string, from: string | null, to: string | null) {
  const { rows } = await tx.query<{ orders: number; units: number; revenue: number }>(TOTALS_SQL, [orgId, from, to]);
  return rows[0] ?? { orders: 0, units: 0, revenue: 0 };
}

/** Everything the KPI card shows except the draft, which lives in the user's Durable Object. */
export async function salesKpis(tx: Client, orgId: string, period: Period): Promise<Omit<Kpis, "draft">> {
  const { rows: anchorRows } = await tx.query<{ anchor: string | null }>(ANCHOR_SQL, [orgId]);
  const anchor = anchorRows[0]?.anchor ?? null;
  const pending = (await tx.query<{ pending: number }>(PENDING_IMPORTS_SQL, [orgId])).rows[0]?.pending ?? 0;

  if (!anchor) {
    const empty = { key: period, label: period === "all_time" ? "All time" : "No orders yet", from: null, to: null, partial: false };
    return {
      period: empty, revenue: 0, orders: 0, units: 0, averageOrderValue: 0, previous: null, revenueChangePercent: null,
      topCustomer: null, topProduct: null, trend: [], forecast: null, pendingImports: pending,
    };
  }

  const range = resolvePeriod(period, anchor);
  const current = await totals(tx, orgId, range.from, range.to);
  const prior = range.previous ? await totals(tx, orgId, range.previous.from, range.previous.to) : null;
  const [customers, products, months] = await Promise.all([
    salesSummary(tx, orgId, "customer", { from: range.from ?? undefined, to: range.to ?? undefined }, 1),
    salesSummary(tx, orgId, "product", { from: range.from ?? undefined, to: range.to ?? undefined }, 1),
    salesSummary(tx, orgId, "month", { from: range.from ?? undefined, to: range.to ?? undefined }, 36),
  ]);
  const window = forecastWindow(anchor);
  const recent = await salesSummary(tx, orgId, "month", window, 3);

  return {
    period: { key: range.key, label: range.label, from: range.from, to: range.to, partial: range.partial },
    revenue: current.revenue,
    orders: current.orders,
    units: current.units,
    averageOrderValue: current.orders ? Math.round((current.revenue / current.orders) * 100) / 100 : 0,
    previous: range.previous && prior ? { label: range.previous.label, revenue: prior.revenue, orders: prior.orders } : null,
    revenueChangePercent: prior && prior.revenue > 0 ? Math.round(((current.revenue - prior.revenue) / prior.revenue) * 1000) / 10 : null,
    topCustomer: customers[0] ? { name: customers[0].label, revenue: customers[0].revenue } : null,
    topProduct: products[0] ? { name: products[0].label, revenue: products[0].revenue } : null,
    trend: months.map((r) => ({ label: r.label, revenue: r.revenue })),
    forecast: runRate(recent),
    pendingImports: pending,
  };
}

/** One readable block for the model, with the same numbers the card shows. */
export function kpiText(k: Kpis): string {
  const pkr = (n: number) => `PKR ${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  const lines = [
    `Sales KPIs for ${k.period.label}${k.period.partial ? " (the period is not over yet, so these are totals so far)" : ""}:`,
    `- Revenue ${pkr(k.revenue)} from ${k.orders} order(s) and ${k.units} unit(s); average order ${pkr(k.averageOrderValue)}. Amounts are before tax.`,
  ];
  if (k.previous) {
    lines.push(
      k.revenueChangePercent === null
        ? `- ${k.previous.label}: ${pkr(k.previous.revenue)} from ${k.previous.orders} order(s), so no percentage change can be worked out.`
        : `- ${k.previous.label}: ${pkr(k.previous.revenue)} from ${k.previous.orders} order(s), a change of ${k.revenueChangePercent}%.`,
    );
  }
  if (k.topCustomer) lines.push(`- Top customer: ${k.topCustomer.name} (${pkr(k.topCustomer.revenue)}).`);
  if (k.topProduct) lines.push(`- Top product: ${k.topProduct.name} (${pkr(k.topProduct.revenue)}).`);
  if (k.forecast) lines.push(`- Next-quarter run-rate: ${pkr(k.forecast.nextQuarterRevenue)} (${k.forecast.basis}). This is arithmetic on past sales, not a prediction.`);
  lines.push(`- Imports still running: ${k.pendingImports}. Your draft order: ${k.draft ? `${k.draft.lines} line(s), ${k.draft.units} unit(s)` : "empty"}.`);
  return lines.join("\n");
}
