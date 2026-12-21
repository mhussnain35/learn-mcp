/**
 * Stockroom Inventory: the queries behind every tool. Each takes the
 * transaction forTenant opened (row-level security already limits it to the
 * caller's company) and ALSO filters on org_id, so a missing policy could never
 * show another company's rows. No function here takes a company from tool input.
 *
 * Stock is never stored as a number that can drift: on hand is the SUM of a
 * product's movements. A change locks the item's row first, so two clerks
 * scanning the same item at the same moment are applied one after the other
 * and the count can't go below zero.
 */
import type { Client } from "pg";
import { z } from "zod";
import { ToolError, notFound } from "./tenant";

export const REASONS = ["receipt", "sale", "adjustment"] as const;
export const PO_STATUSES = ["pending_approval", "approved", "received", "cancelled"] as const;
export const ID = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, "Use the ID as shown, like itm_001.");
/** Free text from staff or suppliers: short, and no control characters. */
export const Note = z.string().max(300).transform((s) => s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ""));

export const StockRowSchema = z.object({
  itemId: z.string(),
  sku: z.string(),
  name: z.string(),
  supplierId: z.string(),
  supplier: z.string(),
  unitCost: z.number(),
  onHand: z.number().int(),
  reorderLevel: z.number().int(),
  reorderQty: z.number().int(),
  status: z.enum(["ok", "low", "out"]),
  notes: z.string(),
});
export type StockRow = z.infer<typeof StockRowSchema>;

export const StockListSchema = z.object({
  items: z.array(StockRowSchema),
  matching: z.number().int(),
  lowCount: z.number().int(),
});

export const SupplierSchema = z.object({
  supplierId: z.string(),
  name: z.string(),
  email: z.string().nullable(),
  leadTimeDays: z.number().int(),
  terms: z.string(),
  items: z.number().int(),
});

export const PoLineSchema = z.object({
  itemId: z.string(),
  item: z.string(),
  sku: z.string(),
  quantity: z.number().int(),
  unitCost: z.number(),
  lineTotal: z.number(),
});
export const PoSchema = z.object({
  poId: z.string(),
  supplierId: z.string(),
  supplier: z.string(),
  status: z.enum(PO_STATUSES),
  notes: z.string(),
  createdBy: z.string(),
  approvedBy: z.string().nullable(),
  createdAt: z.string(),
  approvedAt: z.string().nullable(),
  receivedAt: z.string().nullable(),
  lines: z.array(PoLineSchema),
  total: z.number(),
  needsApproval: z.boolean(),
});
export type Po = z.infer<typeof PoSchema>;

export const PoSummarySchema = z.object({
  poId: z.string(),
  supplier: z.string(),
  status: z.enum(PO_STATUSES),
  lines: z.number().int(),
  units: z.number().int(),
  total: z.number(),
  createdAt: z.string(),
});
export const PoListSchema = z.object({ orders: z.array(PoSummarySchema), matching: z.number().int() });

export const MovementResultSchema = z.object({
  itemId: z.string(),
  item: z.string(),
  previous: z.number().int(),
  onHand: z.number().int(),
  change: z.number().int(),
  reason: z.enum(REASONS),
});

export const KpisSchema = z.object({
  stockValue: z.number(),
  items: z.number().int(),
  lowCount: z.number().int(),
  outCount: z.number().int(),
  openOrders: z.number().int(),
  openOrderValue: z.number(),
  awaitingApproval: z.number().int(),
  receivedUnits30d: z.number().int(),
  soldUnits30d: z.number().int(),
  suppliers: z.number().int(),
  lowest: z.array(z.object({ itemId: z.string(), name: z.string(), onHand: z.number().int(), reorderLevel: z.number().int() })),
});

export const ReorderFormSchema = z.object({
  items: z.array(StockRowSchema),
  suppliers: z.array(z.object({ supplierId: z.string(), name: z.string() })),
  threshold: z.number(),
});

const money = (n: number) => Math.round(n * 100) / 100;

type StockDb = {
  item_id: string; sku: string; name: string; supplier_id: string; supplier: string; unit_cost: string;
  on_hand: number; reorder_level: number; reorder_qty: number; notes: string;
};
const toRow = (r: StockDb): StockRow => ({
  itemId: r.item_id, sku: r.sku, name: r.name, supplierId: r.supplier_id, supplier: r.supplier,
  unitCost: Number(r.unit_cost), onHand: r.on_hand, reorderLevel: r.reorder_level, reorderQty: r.reorder_qty,
  status: r.on_hand <= 0 ? "out" : r.on_hand <= r.reorder_level ? "low" : "ok", notes: r.notes,
});

const STOCK_SQL = `
  SELECT i.item_id, i.sku, i.name, i.supplier_id, s.name AS supplier, i.unit_cost::text AS unit_cost,
         coalesce((SELECT sum(m.qty_change) FROM stock_movements m WHERE m.org_id = i.org_id AND m.item_id = i.item_id), 0)::int AS on_hand,
         i.reorder_level, i.reorder_qty, i.notes
    FROM stock_items i
    JOIN suppliers s ON s.org_id = i.org_id AND s.supplier_id = i.supplier_id
   WHERE i.org_id = $1`;

export async function listStock(
  tx: Client,
  orgId: string,
  f: { search?: string; supplierId?: string; lowOnly?: boolean; limit: number },
): Promise<z.infer<typeof StockListSchema>> {
  const { rows } = await tx.query<StockDb>(
    `SELECT * FROM (${STOCK_SQL}
        AND ($2::text IS NULL OR position(lower($2) in lower(i.name)) > 0 OR position(lower($2) in lower(i.sku)) > 0)
        AND ($3::text IS NULL OR i.supplier_id = $3)) t
      ORDER BY (t.on_hand - t.reorder_level), t.name`,
    [orgId, f.search ?? null, f.supplierId ?? null],
  );
  const all = rows.map(toRow);
  const filtered = f.lowOnly ? all.filter((r) => r.status !== "ok") : all;
  return { items: filtered.slice(0, f.limit), matching: filtered.length, lowCount: all.filter((r) => r.status !== "ok").length };
}

export async function listSuppliers(tx: Client, orgId: string) {
  const { rows } = await tx.query<{ supplier_id: string; name: string; email: string | null; lead_time_days: number; terms: string; items: number }>(
    `SELECT s.supplier_id, s.name, s.email, s.lead_time_days, s.terms,
            (SELECT count(*) FROM stock_items i WHERE i.org_id = s.org_id AND i.supplier_id = s.supplier_id)::int AS items
       FROM suppliers s WHERE s.org_id = $1 ORDER BY s.name`,
    [orgId],
  );
  return rows.map((r) => ({ supplierId: r.supplier_id, name: r.name, email: r.email, leadTimeDays: r.lead_time_days, terms: r.terms, items: r.items }));
}

async function onHandOf(tx: Client, orgId: string, itemId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>(
    "SELECT coalesce(sum(qty_change), 0)::int AS n FROM stock_movements WHERE org_id = $1 AND item_id = $2",
    [orgId, itemId],
  );
  return rows[0].n;
}

/** Locks the item row, checks the new count can't go below zero, then adds the movement. */
export async function recordMovement(
  tx: Client,
  orgId: string,
  userId: string,
  m: { itemId: string; change: number; reason: (typeof REASONS)[number]; note?: string; poId?: string },
): Promise<z.infer<typeof MovementResultSchema>> {
  if (m.change === 0) throw new ToolError("A stock change can't be zero.");
  if (m.reason === "sale" && m.change > 0) throw new ToolError("A sale takes stock out: use a negative quantity_change.");
  if (m.reason === "receipt" && m.change < 0) throw new ToolError("A receipt adds stock: use a positive quantity_change.");
  const item = await tx.query<{ name: string }>(
    "SELECT name FROM stock_items WHERE org_id = $1 AND item_id = $2 FOR UPDATE",
    [orgId, m.itemId],
  );
  if (item.rowCount === 0) throw notFound("Item", [m.itemId]);
  const previous = await onHandOf(tx, orgId, m.itemId);
  if (previous + m.change < 0) {
    throw new ToolError(`Not enough stock: ${item.rows[0].name} has ${previous} on hand, so it can't go down by ${-m.change}. Nothing was changed.`);
  }
  await tx.query(
    "INSERT INTO stock_movements (org_id, item_id, qty_change, reason, po_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [orgId, m.itemId, m.change, m.reason, m.poId ?? null, m.note ?? "", userId],
  );
  return { itemId: m.itemId, item: item.rows[0].name, previous, onHand: previous + m.change, change: m.change, reason: m.reason };
}

// ---------------------------------------------------------------- purchase orders

export interface NewPoLine { item_id: string; quantity: number }

type PoDb = {
  po_id: string; supplier_id: string; supplier: string; status: Po["status"]; notes: string; created_by: string;
  approved_by: string | null; created_at: string; approved_at: string | null; received_at: string | null;
};

export async function getPurchaseOrder(tx: Client, orgId: string, poId: string, threshold = 0): Promise<Po> {
  const head = await tx.query<PoDb>(
    `SELECT p.po_id, p.supplier_id, s.name AS supplier, p.status, p.notes, p.created_by, p.approved_by,
            p.created_at::text, p.approved_at::text, p.received_at::text
       FROM purchase_orders p JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
      WHERE p.org_id = $1 AND p.po_id = $2`,
    [orgId, poId],
  );
  if (head.rowCount === 0) throw notFound("Purchase order", [poId]);
  const lines = await tx.query<{ item_id: string; item: string; sku: string; quantity: number; unit_cost: string }>(
    `SELECT l.item_id, i.name AS item, i.sku, l.quantity, l.unit_cost::text AS unit_cost
       FROM po_lines l JOIN stock_items i ON i.org_id = l.org_id AND i.item_id = l.item_id
      WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY i.name`,
    [orgId, poId],
  );
  const h = head.rows[0];
  const parsed = lines.rows.map((l) => {
    const unitCost = Number(l.unit_cost);
    return { itemId: l.item_id, item: l.item, sku: l.sku, quantity: l.quantity, unitCost, lineTotal: money(unitCost * l.quantity) };
  });
  const total = money(parsed.reduce((t, l) => t + l.lineTotal, 0));
  return {
    poId: h.po_id, supplierId: h.supplier_id, supplier: h.supplier, status: h.status, notes: h.notes,
    createdBy: h.created_by, approvedBy: h.approved_by, createdAt: h.created_at, approvedAt: h.approved_at, receivedAt: h.received_at,
    lines: parsed, total, needsApproval: h.status === "pending_approval" || total >= threshold,
  };
}

export async function listPurchaseOrders(tx: Client, orgId: string, status: Po["status"] | undefined, limit: number) {
  const { rows } = await tx.query<{ po_id: string; supplier: string; status: Po["status"]; lines: number; units: number; total: string; created_at: string }>(
    `SELECT p.po_id, s.name AS supplier, p.status, count(l.item_id)::int AS lines,
            coalesce(sum(l.quantity), 0)::int AS units, coalesce(sum(l.quantity * l.unit_cost), 0)::text AS total, p.created_at::text
       FROM purchase_orders p
       JOIN suppliers s ON s.org_id = p.org_id AND s.supplier_id = p.supplier_id
       LEFT JOIN po_lines l ON l.org_id = p.org_id AND l.po_id = p.po_id
      WHERE p.org_id = $1 AND ($2::text IS NULL OR p.status = $2)
      GROUP BY p.po_id, s.name, p.status, p.created_at
      ORDER BY p.created_at DESC, p.po_id LIMIT 200`,
    [orgId, status ?? null],
  );
  const orders = rows.map((r) => ({ poId: r.po_id, supplier: r.supplier, status: r.status, lines: r.lines, units: r.units, total: money(Number(r.total)), createdAt: r.created_at }));
  return { orders: orders.slice(0, limit), matching: orders.length };
}

/**
 * Creates a purchase order from lines for ONE supplier. Every item must be the
 * caller's and must be sold by that supplier. A total at or above the company's
 * threshold waits for a manager; a smaller one is approved straight away.
 * `poId` lets a draft submit under a fixed ID, so a retry returns the saved order.
 */
export async function createPurchaseOrder(
  tx: Client,
  orgId: string,
  userId: string,
  input: { supplierId: string; lines: NewPoLine[]; notes: string; threshold: number; poId?: string },
): Promise<Po> {
  const poId = input.poId ?? `PO-${new Date().getUTCFullYear()}-${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  if (input.poId) {
    const existing = await tx.query("SELECT 1 FROM purchase_orders WHERE org_id = $1 AND po_id = $2", [orgId, poId]);
    if (existing.rowCount) return getPurchaseOrder(tx, orgId, poId, input.threshold);
  }
  const supplier = await tx.query("SELECT 1 FROM suppliers WHERE org_id = $1 AND supplier_id = $2", [orgId, input.supplierId]);
  if (supplier.rowCount === 0) throw notFound("Supplier", [input.supplierId]);
  const ids = input.lines.map((l) => l.item_id);
  if (new Set(ids).size !== ids.length) throw new ToolError("Each item can appear once on a purchase order. Add the quantities together into one line.");
  const items = await tx.query<{ item_id: string; supplier_id: string; unit_cost: string }>(
    "SELECT item_id, supplier_id, unit_cost::text AS unit_cost FROM stock_items WHERE org_id = $1 AND item_id = ANY($2::text[])",
    [orgId, ids],
  );
  const byId = new Map(items.rows.map((r) => [r.item_id, r]));
  const missing = ids.filter((id) => !byId.has(id));
  if (missing.length) throw notFound("Item", missing);
  const wrong = ids.filter((id) => byId.get(id)!.supplier_id !== input.supplierId);
  if (wrong.length) throw new ToolError(`Item ${wrong.join(", ")} is not sold by supplier ${input.supplierId}. Make one purchase order per supplier.`);
  const total = money(input.lines.reduce((t, l) => t + Number(byId.get(l.item_id)!.unit_cost) * l.quantity, 0));
  const approved = total < input.threshold;
  await tx.query(
    `INSERT INTO purchase_orders (org_id, po_id, supplier_id, status, notes, created_by, approved_by, approved_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7, CASE WHEN $4 = 'approved' THEN now() END)`,
    [orgId, poId, input.supplierId, approved ? "approved" : "pending_approval", input.notes, userId, approved ? userId : null],
  );
  for (const l of input.lines) {
    await tx.query(
      "INSERT INTO po_lines (org_id, po_id, item_id, quantity, unit_cost) VALUES ($1,$2,$3,$4,$5)",
      [orgId, poId, l.item_id, l.quantity, byId.get(l.item_id)!.unit_cost],
    );
  }
  return getPurchaseOrder(tx, orgId, poId, input.threshold);
}

async function lockPo(tx: Client, orgId: string, poId: string): Promise<{ status: Po["status"] }> {
  const r = await tx.query<{ status: Po["status"] }>("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_id = $2 FOR UPDATE", [orgId, poId]);
  if (r.rowCount === 0) throw notFound("Purchase order", [poId]);
  return r.rows[0];
}

export async function approvePurchaseOrder(tx: Client, orgId: string, userId: string, poId: string): Promise<Po> {
  const { status } = await lockPo(tx, orgId, poId);
  if (status !== "pending_approval") throw new ToolError(`Purchase order ${poId} is ${status}, so it can't be approved now.`);
  await tx.query("UPDATE purchase_orders SET status = 'approved', approved_by = $3, approved_at = now() WHERE org_id = $1 AND po_id = $2", [orgId, poId, userId]);
  return getPurchaseOrder(tx, orgId, poId);
}

export async function cancelPurchaseOrder(tx: Client, orgId: string, poId: string): Promise<Po> {
  const { status } = await lockPo(tx, orgId, poId);
  if (status !== "pending_approval" && status !== "approved") throw new ToolError(`Purchase order ${poId} is ${status}, so it can't be cancelled.`);
  await tx.query("UPDATE purchase_orders SET status = 'cancelled' WHERE org_id = $1 AND po_id = $2", [orgId, poId]);
  return getPurchaseOrder(tx, orgId, poId);
}

/** Books every line into stock as a receipt and marks the order received, once. */
export async function receivePurchaseOrder(tx: Client, orgId: string, userId: string, poId: string): Promise<Po> {
  const { status } = await lockPo(tx, orgId, poId);
  if (status !== "approved") {
    throw new ToolError(
      status === "received" ? `Purchase order ${poId} was already received. Nothing was added to stock again.`
        : status === "pending_approval" ? `Purchase order ${poId} is waiting for a manager's approval, so it can't be received yet.`
        : `Purchase order ${poId} is ${status}, so it can't be received.`,
    );
  }
  const lines = await tx.query<{ item_id: string; quantity: number }>("SELECT item_id, quantity FROM po_lines WHERE org_id = $1 AND po_id = $2", [orgId, poId]);
  for (const l of lines.rows) await recordMovement(tx, orgId, userId, { itemId: l.item_id, change: l.quantity, reason: "receipt", poId, note: `Received ${poId}` });
  await tx.query("UPDATE purchase_orders SET status = 'received', received_at = now() WHERE org_id = $1 AND po_id = $2", [orgId, poId]);
  return getPurchaseOrder(tx, orgId, poId);
}

// ---------------------------------------------------------------- dashboard

export async function inventoryKpis(tx: Client, orgId: string): Promise<z.infer<typeof KpisSchema>> {
  const all = (await listStock(tx, orgId, { limit: 1000 })).items;
  const open = await tx.query<{ n: number; v: string; pending: number }>(
    `SELECT count(DISTINCT p.po_id)::int AS n, coalesce(sum(l.quantity * l.unit_cost), 0)::text AS v,
            count(DISTINCT p.po_id) FILTER (WHERE p.status = 'pending_approval')::int AS pending
       FROM purchase_orders p LEFT JOIN po_lines l ON l.org_id = p.org_id AND l.po_id = p.po_id
      WHERE p.org_id = $1 AND p.status IN ('pending_approval', 'approved')`,
    [orgId],
  );
  const moves = await tx.query<{ received: number; sold: number }>(
    `SELECT coalesce(sum(qty_change) FILTER (WHERE reason = 'receipt'), 0)::int AS received,
            coalesce(-sum(qty_change) FILTER (WHERE reason = 'sale'), 0)::int AS sold
       FROM stock_movements WHERE org_id = $1 AND created_at >= now() - interval '30 days'`,
    [orgId],
  );
  const sup = await tx.query<{ n: number }>("SELECT count(*)::int AS n FROM suppliers WHERE org_id = $1", [orgId]);
  return {
    stockValue: money(all.reduce((t, r) => t + r.onHand * r.unitCost, 0)),
    items: all.length,
    lowCount: all.filter((r) => r.status === "low").length,
    outCount: all.filter((r) => r.status === "out").length,
    openOrders: open.rows[0].n,
    openOrderValue: money(Number(open.rows[0].v)),
    awaitingApproval: open.rows[0].pending,
    receivedUnits30d: moves.rows[0].received,
    soldUnits30d: moves.rows[0].sold,
    suppliers: sup.rows[0].n,
    lowest: all.slice(0, 5).map((r) => ({ itemId: r.itemId, name: r.name, onHand: r.onHand, reorderLevel: r.reorderLevel })),
  };
}

export function stockText(list: z.infer<typeof StockListSchema>): string {
  if (list.items.length === 0) return "No items match. Try a different search, or check list_suppliers.";
  return [
    `${list.matching} item(s) match, ${list.lowCount} at or below their reorder level overall. Showing ${list.items.length}:`,
    ...list.items.map((i) => `- ${i.sku} ${i.name} (${i.itemId}): ${i.onHand} on hand, reorder at ${i.reorderLevel}, ${i.status}, supplier ${i.supplier}, cost ${i.unitCost}`),
  ].join("\n");
}

export function poText(po: Po): string {
  return [
    `Purchase order ${po.poId} to ${po.supplier}: ${po.status.replace("_", " ")}.`,
    ...po.lines.map((l) => `- ${l.quantity} x ${l.item} (${l.itemId}) at ${l.unitCost} = ${l.lineTotal}`),
    `Total ${po.total}.${po.status === "pending_approval" ? " A manager must approve it before it can be received." : ""}`,
  ].join("\n");
}
