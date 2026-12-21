/**
 * Per-company settings (book lesson 19.11): stored in the company's own
 * database under row-level security, cached in Workers KV under
 * org:<orgId>:inventory-settings, and the cache entry deleted on every update.
 */
import { z } from "zod";
import { forTenant, type RouterEnv } from "./router";
import { tenantKey, type TenantContext } from "./tenant";

export const CURRENCIES = ["PKR", "USD", "AED", "SAR", "GBP", "EUR"] as const;

export const SettingsSchema = z.object({
  currency: z.enum(CURRENCIES),
  po_approval_threshold: z.number().min(0).max(1_000_000_000),
});
export type Settings = z.infer<typeof SettingsSchema>;

/** What a company gets before an admin changes anything (same as the column defaults). */
export const DEFAULT_SETTINGS: Settings = { currency: "PKR", po_approval_threshold: 50000 };

const CACHE_SECONDS = 3600;

type Row = { currency: Settings["currency"]; po_approval_threshold: string };
const toSettings = (r: Row): Settings => ({ ...r, po_approval_threshold: Number(r.po_approval_threshold) });

export async function getSettings(ctx: TenantContext, env: RouterEnv): Promise<Settings> {
  const key = tenantKey(ctx, "inventory-settings");
  const cached = await env.CACHE.get<Settings>(key, "json");
  if (cached) return cached;

  const settings = await forTenant(ctx, env, async (tx) => {
    const { rows } = await tx.query<Row>(
      "SELECT currency, po_approval_threshold::text FROM company_settings WHERE org_id = $1",
      [ctx.orgId],
    );
    return rows[0] ? toSettings(rows[0]) : DEFAULT_SETTINGS;
  });
  await env.CACHE.put(key, JSON.stringify(settings), { expirationTtl: CACHE_SECONDS });
  return settings;
}

export async function updateSettings(ctx: TenantContext, env: RouterEnv, patch: Partial<Settings>): Promise<Settings> {
  const settings = await forTenant(ctx, env, async (tx) => {
    // One upsert: the first change creates the company's row from the
    // defaults, later ones change only the fields given.
    const { rows } = await tx.query<Row>(
      `INSERT INTO company_settings (org_id, currency, po_approval_threshold, updated_by)
       VALUES ($1, coalesce($2, 'PKR'), coalesce($3, 50000), $4)
       ON CONFLICT (org_id) DO UPDATE SET
         currency              = coalesce($2, company_settings.currency),
         po_approval_threshold = coalesce($3, company_settings.po_approval_threshold),
         updated_at = now(), updated_by = $4
       WHERE company_settings.org_id = $1
       RETURNING currency, po_approval_threshold::text`,
      [ctx.orgId, patch.currency ?? null, patch.po_approval_threshold ?? null, ctx.userId],
    );
    return toSettings(rows[0]);
  });
  // After the commit, so a reader can't cache the old value again in between.
  await env.CACHE.delete(tenantKey(ctx, "inventory-settings"));
  return settings;
}
