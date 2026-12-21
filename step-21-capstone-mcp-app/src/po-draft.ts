import type { Client } from "pg";
import { z } from "zod";
import { notFound } from "./tenant";
import { DRAFT_TTL_MS, type Draft } from "./user-state";

export const DraftViewSchema = z.object({
  draftId: z.string().nullable(),
  supplierId: z.string().nullable(),
  supplier: z.string().nullable(),
  notes: z.string(),
  items: z.array(z.object({
    itemId: z.string(),
    item: z.string(),
    quantity: z.number().int(),
    unitCost: z.number(),
    lineTotal: z.number(),
  })),
  estimatedTotal: z.number(),
  expiresAt: z.string().nullable(),
});
export type DraftView = z.infer<typeof DraftViewSchema>;

export const EMPTY_DRAFT_VIEW: DraftView = { draftId: null, supplierId: null, supplier: null, notes: "", items: [], estimatedTotal: 0, expiresAt: null };

/** The PO ID a draft is saved under: the same draft always gives the same ID, so a retry returns the saved order. */
export function draftPoId(draft: Pick<Draft, "id">, today: string): string {
  return `PO-${today.slice(0, 4)}-D${draft.id}`;
}

/** The item's supplier, when the item is the caller's. A foreign item looks missing. */
export async function itemSupplier(tx: Client, orgId: string, itemId: string): Promise<string> {
  const r = await tx.query<{ supplier_id: string }>("SELECT supplier_id FROM stock_items WHERE org_id = $1 AND item_id = $2", [orgId, itemId]);
  if (r.rowCount === 0) throw notFound("Item", [itemId]);
  return r.rows[0].supplier_id;
}

export async function assertSupplier(tx: Client, orgId: string, supplierId: string): Promise<void> {
  const r = await tx.query("SELECT 1 FROM suppliers WHERE org_id = $1 AND supplier_id = $2", [orgId, supplierId]);
  if (r.rowCount === 0) throw notFound("Supplier", [supplierId]);
}

/** The draft with names and today's costs, for the model to read back to the user. */
export async function describeDraft(tx: Client, orgId: string, draft: Draft | null): Promise<DraftView> {
  if (!draft) return EMPTY_DRAFT_VIEW;
  const items = draft.items.length
    ? await tx.query<{ item_id: string; name: string; unit_cost: string }>(
        "SELECT item_id, name, unit_cost::text AS unit_cost FROM stock_items WHERE org_id = $1 AND item_id = ANY($2::text[])",
        [orgId, draft.items.map((i) => i.itemId)],
      )
    : { rows: [] };
  const byId = new Map(items.rows.map((p) => [p.item_id, p]));
  const lines = draft.items.flatMap((i) => {
    const p = byId.get(i.itemId);
    if (!p) return [];
    const unitCost = Number(p.unit_cost);
    return [{ itemId: i.itemId, item: p.name, quantity: i.quantity, unitCost, lineTotal: Math.round(unitCost * i.quantity * 100) / 100 }];
  });
  let supplier: string | null = null;
  if (draft.supplierId) {
    const s = await tx.query<{ name: string }>("SELECT name FROM suppliers WHERE org_id = $1 AND supplier_id = $2", [orgId, draft.supplierId]);
    supplier = s.rows[0]?.name ?? null;
  }
  return {
    draftId: draft.id, supplierId: draft.supplierId, supplier, notes: draft.notes, items: lines,
    estimatedTotal: Math.round(lines.reduce((t, i) => t + i.lineTotal, 0) * 100) / 100,
    expiresAt: new Date(draft.updatedAt + DRAFT_TTL_MS).toISOString(),
  };
}

export function draftText(view: DraftView): string {
  if (view.items.length === 0) return "Your purchase-order draft is empty. Use add_to_po_draft to start one.";
  return [
    `Draft purchase order to ${view.supplier ?? "no supplier yet"}${view.notes ? ` (note: ${view.notes})` : ""}:`,
    ...view.items.map((i) => `- ${i.quantity} x ${i.item} at ${i.unitCost} = ${i.lineTotal}`),
    `Estimated total: ${view.estimatedTotal} (today's costs; submit_po_draft creates the order).`,
  ].join("\n");
}
