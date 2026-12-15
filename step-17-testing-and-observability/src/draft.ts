import type { Client } from "pg";
import { z } from "zod";
import { notFound } from "./tenant";
import { DRAFT_TTL_MS, type Draft } from "./user-state";

export const DraftViewSchema = z.object({
  draftId: z.string().nullable(),
  customerId: z.string().nullable(),
  customer: z.string().nullable(),
  notes: z.string(),
  items: z.array(z.object({
    productId: z.string(),
    product: z.string(),
    quantity: z.number().int(),
    unitPrice: z.number(),
    lineTotal: z.number(),
  })),
  estimatedTotal: z.number(),
  expiresAt: z.string().nullable(),
});
export type DraftView = z.infer<typeof DraftViewSchema>;

export const EMPTY_DRAFT_VIEW: DraftView = {
  draftId: null, customerId: null, customer: null, notes: "", items: [], estimatedTotal: 0, expiresAt: null,
};

/** The order ID a draft is saved under: the same draft always gives the same ID, so a retry returns the saved order. */
export function draftOrderId(draft: Pick<Draft, "id">, today: string): string {
  return `SO-${today.slice(0, 4)}-D${draft.id}`;
}

export async function assertProduct(tx: Client, orgId: string, productId: string): Promise<void> {
  const r = await tx.query("SELECT 1 FROM products WHERE org_id = $1 AND product_id = $2", [orgId, productId]);
  if (r.rowCount === 0) throw notFound("Product", [productId]);
}

export async function assertCustomer(tx: Client, orgId: string, customerId: string): Promise<void> {
  const r = await tx.query("SELECT 1 FROM customers WHERE org_id = $1 AND customer_id = $2", [orgId, customerId]);
  if (r.rowCount === 0) throw notFound("Customer", [customerId]);
}

/** The draft with names and today's prices, for the model to read back to the user. */
export async function describeDraft(tx: Client, orgId: string, draft: Draft | null): Promise<DraftView> {
  if (!draft) return EMPTY_DRAFT_VIEW;
  const products = draft.items.length
    ? await tx.query<{ product_id: string; name: string; list_price: string }>(
        "SELECT product_id, name, list_price::text AS list_price FROM products WHERE org_id = $1 AND product_id = ANY($2::text[])",
        [orgId, draft.items.map((i) => i.productId)],
      )
    : { rows: [] };
  const byId = new Map(products.rows.map((p) => [p.product_id, p]));
  const items = draft.items.flatMap((i) => {
    const p = byId.get(i.productId);
    if (!p) return []; // the product was removed after it was added
    const unitPrice = Number(p.list_price);
    return [{ productId: i.productId, product: p.name, quantity: i.quantity, unitPrice, lineTotal: Math.round(unitPrice * i.quantity * 100) / 100 }];
  });
  let customer: string | null = null;
  if (draft.customerId) {
    const c = await tx.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 AND customer_id = $2", [orgId, draft.customerId]);
    customer = c.rows[0]?.name ?? null;
  }
  return {
    draftId: draft.id,
    customerId: draft.customerId,
    customer,
    notes: draft.notes,
    items,
    estimatedTotal: Math.round(items.reduce((t, i) => t + i.lineTotal, 0) * 100) / 100,
    expiresAt: new Date(draft.updatedAt + DRAFT_TTL_MS).toISOString(),
  };
}

export function draftText(view: DraftView): string {
  if (view.items.length === 0) return "Your draft order is empty. Use add_to_draft to start one.";
  return [
    `Draft order for ${view.customer ?? "no customer yet"}${view.notes ? ` (note: ${view.notes})` : ""}:`,
    ...view.items.map((i) => `- ${i.quantity} x ${i.product} at PKR ${i.unitPrice} = PKR ${i.lineTotal}`),
    `Estimated total: PKR ${view.estimatedTotal} before tax (today's list prices; submit_draft saves the order).`,
  ].join("\n");
}
