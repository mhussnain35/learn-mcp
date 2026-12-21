/**
 * Plans, usage limits and Stripe (step 20). See SECURITY.md and DISTRIBUTION.md.
 *
 * The rules, in one place:
 *  - The SERVER decides, on every tool call, whether the company's plan and
 *    this month's usage allow it. The model, the tool description and the
 *    widgets only report the answer (book lesson 17.9).
 *  - Payment happens on Stripe's own page, reached by a link. Nothing here, and
 *    no widget, ever takes a card number.
 *  - A company's plan changes only when Stripe's signed webhook says so. The
 *    company comes from what the server recorded when it made the Checkout
 *    session, never from metadata or anything a client sent.
 *  - Each Stripe event is applied once, and an event older than one already
 *    applied is ignored.
 */
import type { Client } from "pg";
import { z } from "zod";
import type { PlanLimits, UsageCounts } from "./company-usage";
import { forShared, type RouterEnv } from "./router";
import { ToolError, adminOnly, type TenantContext } from "./tenant";
import { companyUsage } from "./user-state-client";

export const PLAN_IDS = ["free", "pro", "team"] as const;
export type PlanId = (typeof PLAN_IDS)[number];
export const PAID_PLANS = ["pro", "team"] as const;

/** Reports and imports: the work that costs the most to run. They also count as heavy runs. */
export const HEAVY_TOOLS = new Set(["bulk_import_orders", "start_sales_report", "generate_sales_report"]);
/** Always allowed, so a company at its limit can still see why and upgrade. */
export const BILLING_TOOLS = new Set(["get_my_plan", "upgrade_plan"]);

export interface BillingEnv extends RouterEnv {
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  BETTER_AUTH_URL: string;
  /** "off" for a directory listing that may not show plans or upgrade links (OpenAI plugin guidelines 5.1). */
  BILLING_UPGRADE_LINKS?: string;
}

export const upgradeLinksOn = (env: Pick<BillingEnv, "BILLING_UPGRADE_LINKS">) => env.BILLING_UPGRADE_LINKS !== "off";

export const PlanRowSchema = z.object({
  plan_id: z.enum(PLAN_IDS),
  name: z.string(),
  price_cents: z.number().int(),
  monthly_calls: z.number().int(),
  monthly_heavy: z.number().int(),
});
export type PlanRow = z.infer<typeof PlanRowSchema>;

export const PlanViewSchema = z.object({
  plan: z.enum(PLAN_IDS),
  planName: z.string(),
  priceUsdPerMonth: z.number(),
  period: z.string(),
  resetsOn: z.string(),
  calls: z.object({ used: z.number(), limit: z.number() }),
  heavy: z.object({ used: z.number(), limit: z.number() }),
  canUpgrade: z.boolean(),
  upgradeTo: z.array(z.enum(PAID_PLANS)),
  note: z.string(),
});
export type PlanView = z.infer<typeof PlanViewSchema>;

const limitsOf = (p: PlanRow): PlanLimits => ({ planId: p.plan_id, monthlyCalls: p.monthly_calls, monthlyHeavy: p.monthly_heavy });

// ------------------------------------------------------------------ reading

type PlanRowDb = { plan_id: PlanId; name: string; price_cents: number; monthly_calls: number; monthly_heavy: number };

/** The company's current plan row, from Neon. A company with no row is on Free. */
export async function readPlan(env: Pick<RouterEnv, "HYPERDRIVE">, orgId: string): Promise<PlanRow> {
  return forShared(orgId, env, async (tx) => {
    const { rows } = await tx.query<PlanRowDb>(
      `SELECT p.plan_id, p.name, p.price_cents, p.monthly_calls, p.monthly_heavy
         FROM plans p
        WHERE p.plan_id = COALESCE((SELECT plan_id FROM company_plans WHERE org_id = $1), 'free')`,
      [orgId],
    );
    return PlanRowSchema.parse(rows[0]);
  });
}

export async function listPlans(env: Pick<RouterEnv, "HYPERDRIVE">, orgId: string): Promise<PlanRow[]> {
  return forShared(orgId, env, async (tx) => {
    const { rows } = await tx.query<PlanRowDb>("SELECT plan_id, name, price_cents, monthly_calls, monthly_heavy FROM plans ORDER BY rank");
    return rows.map((r) => PlanRowSchema.parse(r));
  });
}

/** The company's limits: from its Durable Object's copy if fresh, else read from Neon and stored. */
export async function currentLimits(tenant: TenantContext, env: Pick<RouterEnv, "HYPERDRIVE">): Promise<PlanLimits> {
  const usage = companyUsage(tenant);
  const known = await usage.getPlan();
  if (known) return known;
  const limits = limitsOf(await readPlan(env, tenant.orgId));
  await usage.setPlan(limits);
  return limits;
}

/** The first day of next month, UTC: when the counts start again. */
export function resetsOn(period: string): string {
  const [y, m] = period.split("-").map(Number);
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}

const DOLLARS = (cents: number) => cents / 100;

// ------------------------------------------------------------ the gate

/**
 * Called at the start of every tool call. Returns null when the call may go
 * on (and has been counted), or the message to give the model when it may not.
 */
export async function planGate(tenant: TenantContext, env: BillingEnv, tool: string): Promise<string | null> {
  if (BILLING_TOOLS.has(tool)) return null;
  const limits = await currentLimits(tenant, env);
  const result = await companyUsage(tenant).consume(limits, HEAVY_TOOLS.has(tool));
  if (result.allowed) return null;

  const plan = (await listPlans(env, tenant.orgId)).find((p) => p.plan_id === limits.planId);
  const name = plan?.name ?? limits.planId;
  const resets = resetsOn(result.usage.period);
  const what =
    result.reason === "calls"
      ? `all ${limits.monthlyCalls} tool calls included in its ${name} plan this month`
      : limits.monthlyHeavy === 0
        ? `no reports or imports: they are not included in its ${name} plan`
        : `all ${limits.monthlyHeavy} reports and imports included in its ${name} plan this month`;
  const how = !upgradeLinksOn(env)
    ? "Tell the user the plan limit is reached and that the company's admin can change the plan on Stockroom's website."
    : tenant.role === "admin"
      ? "The user is an admin, so tell them they can upgrade: call upgrade_plan with the plan they choose, and give them the Stripe link it returns. The link opens outside the chat."
      : "Tell the user to ask a company admin to upgrade the plan.";
  return `PLAN_LIMIT: this company has used ${what}. Counts start again on ${resets}. ${how} Do not retry this call.`;
}

export async function planView(tenant: TenantContext, env: BillingEnv): Promise<PlanView> {
  const limits = await currentLimits(tenant, env);
  const usage: UsageCounts = await companyUsage(tenant).usage();
  const plans = await listPlans(env, tenant.orgId);
  const plan = plans.find((p) => p.plan_id === limits.planId) ?? plans[0];
  const higher = plans.filter((p) => p.price_cents > plan.price_cents).map((p) => p.plan_id as (typeof PAID_PLANS)[number]);
  const canUpgrade = upgradeLinksOn(env) && tenant.role === "admin" && higher.length > 0;
  return {
    plan: plan.plan_id,
    planName: plan.name,
    priceUsdPerMonth: DOLLARS(plan.price_cents),
    period: usage.period,
    resetsOn: resetsOn(usage.period),
    calls: { used: usage.calls, limit: limits.monthlyCalls },
    heavy: { used: usage.heavy, limit: limits.monthlyHeavy },
    canUpgrade,
    upgradeTo: canUpgrade ? higher : [],
    note: !upgradeLinksOn(env)
      ? "Plans are managed on Stockroom's website."
      : canUpgrade
        ? "To upgrade, ask for the Pro or Team plan. Payment happens on Stripe's own page, outside the chat."
        : tenant.role === "admin"
          ? "This is the highest plan."
          : "Only a company admin can change the plan.",
  };
}

export function planText(v: PlanView): string {
  const heavy = v.heavy.limit === 0 ? "reports and imports are not included" : `${v.heavy.used} of ${v.heavy.limit} reports and imports used`;
  return `${v.planName} plan (US$${v.priceUsdPerMonth} a month). ${v.calls.used} of ${v.calls.limit} tool calls used in ${v.period}; ${heavy}. Counts start again on ${v.resetsOn}. ${v.note}`;
}

// ------------------------------------------------------------ Stripe API

async function stripePost(env: BillingEnv, path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetch(`https://api.stripe.com/v1/${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.STRIPE_SECRET_KEY}`,
        "content-type": "application/x-www-form-urlencoded",
        "idempotency-key": crypto.randomUUID(),
      },
      body: new URLSearchParams(params),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new ToolError("Stripe didn't answer in time. Nothing was charged. Try again in a moment.");
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    // Log the Stripe error type only: its message can quote request values.
    console.error("stripe error", { path, status: response.status, type: (body.error as { type?: string } | undefined)?.type ?? "unknown" });
    throw new ToolError("Stripe couldn't start the checkout. Nothing was charged. Try again in a moment.");
  }
  return body;
}

/**
 * A Stripe Checkout link for one plan, for the signed-in company. Only a company
 * admin may ask (a member who isn't an admin is refused), the session is made on
 * the server, and the session ID is recorded against this company so the
 * webhook can find it. The price comes from the plans table, never from input.
 */
export async function createCheckout(tenant: TenantContext, env: BillingEnv, planId: (typeof PAID_PLANS)[number]): Promise<{ url: string; planId: string }> {
  if (tenant.role !== "admin") throw adminOnly("upgrade_plan", tenant);
  if (!upgradeLinksOn(env)) throw new ToolError("Plans are managed on Stockroom's website in this listing. Upgrades can't be started from here.");

  const plans = await listPlans(env, tenant.orgId);
  const target = plans.find((p) => p.plan_id === planId);
  const nowOn = (await readPlan(env, tenant.orgId)).plan_id;
  const current = plans.find((p) => p.plan_id === nowOn);
  if (!target || target.price_cents <= 0) throw new ToolError("Choose pro or team.");
  if (current && current.price_cents >= target.price_cents) {
    throw new ToolError(`This company is already on the ${current.name} plan, which is the same or higher. Choose a higher plan.`);
  }

  const base = env.BETTER_AUTH_URL;
  const session = await stripePost(env, "checkout/sessions", {
    mode: "subscription",
    success_url: `${base}/billing/done`,
    cancel_url: `${base}/billing/cancelled`,
    "line_items[0][quantity]": "1",
    "line_items[0][price_data][currency]": "usd",
    "line_items[0][price_data][unit_amount]": String(target.price_cents),
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][price_data][product_data][name]": `Stockroom ${target.name}`,
  });
  const id = typeof session.id === "string" ? session.id : "";
  const url = typeof session.url === "string" ? session.url : "";
  if (!id || !url.startsWith("https://checkout.stripe.com/")) {
    throw new ToolError("Stripe didn't return a checkout link. Nothing was charged. Try again in a moment.");
  }

  await forShared(tenant.orgId, env, (tx) =>
    tx.query("INSERT INTO billing_refs (ref, kind, company, user_id, plan_id) VALUES ($1, 'checkout_session', $2, $3, $4)", [id, tenant.orgId, tenant.userId, planId]),
  tenant.requestId);
  return { url, planId };
}

// ----------------------------------------------------------- the webhook

const TOLERANCE_SECONDS = 300;

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Stripe-Signature check on the RAW body (the signature covers the exact bytes Stripe sent). */
export async function verifyStripeSignature(rawBody: string, header: string | null, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = header.split(",").map((p) => p.trim().split("="));
  const t = parts.find(([k]) => k === "t")?.[1];
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v ?? "");
  if (!t || !/^\d+$/.test(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - Number(t)) > TOLERANCE_SECONDS) return false;
  const expected = await hmacHex(secret, `${t}.${rawBody}`);
  return signatures.some((s) => sameText(s, expected));
}

const EventSchema = z.object({
  id: z.string().min(1).max(255),
  type: z.string().max(255),
  created: z.number().int(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});
type StripeEvent = z.infer<typeof EventSchema>;

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 && v.length <= 255 ? v : null);

/** What an event asks for: a plan to set (with the company-finding reference), or nothing. */
type Change = { ref: string; setPlan: PlanId | "from_session"; customer: string | null; subscription: string | null; sessionPlanFromRef: boolean };

function changeFor(event: StripeEvent): Change | null {
  const o = event.data.object;
  switch (event.type) {
    case "checkout.session.completed": {
      const paid = o.payment_status === "paid" || o.payment_status === "no_payment_required";
      const ref = str(o.id);
      if (!paid || !ref || o.mode !== "subscription") return null;
      return { ref, setPlan: "from_session", customer: str(o.customer), subscription: str(o.subscription), sessionPlanFromRef: true };
    }
    case "customer.subscription.deleted": {
      const ref = str(o.id);
      return ref ? { ref, setPlan: "free", customer: str(o.customer), subscription: ref, sessionPlanFromRef: false } : null;
    }
    case "customer.subscription.updated": {
      const ref = str(o.id);
      const ended = o.status === "canceled" || o.status === "unpaid" || o.status === "incomplete_expired";
      return ref && ended ? { ref, setPlan: "free", customer: str(o.customer), subscription: ref, sessionPlanFromRef: false } : null;
    }
    default:
      return null;
  }
}

export type WebhookOutcome = "applied" | "duplicate" | "stale" | "ignored" | "unknown_company";

/** The one company a Stripe reference belongs to, through the narrow lookup function. */
async function companyFor(env: Pick<RouterEnv, "HYPERDRIVE">, ref: string): Promise<string | null> {
  return forShared("stripe-webhook", env, async (tx) => {
    const { rows } = await tx.query<{ org: string | null }>("SELECT company_for_stripe_ref($1) AS org", [ref]);
    return rows[0]?.org ?? null;
  });
}

async function applyChange(tx: Client, orgId: string, event: StripeEvent, change: Change): Promise<Exclude<WebhookOutcome, "ignored" | "unknown_company">> {
  // Once per event: a second copy finds the row and stops. This is in the same
  // transaction as the plan change, so a failure rolls both back and Stripe retries.
  const seen = await tx.query("INSERT INTO stripe_events (org_id, event_id, type) VALUES ($1, $2, $3) ON CONFLICT (event_id) DO NOTHING", [orgId, event.id, event.type]);
  if (seen.rowCount === 0) return "duplicate";

  let plan: PlanId;
  if (change.setPlan === "from_session") {
    // The plan the SERVER recorded for this session, never one named in the event.
    const { rows } = await tx.query<{ plan_id: PlanId | null }>("SELECT plan_id FROM billing_refs WHERE ref = $1 AND company = $2", [change.ref, orgId]);
    const recorded = rows[0]?.plan_id;
    if (!recorded) return "stale";
    plan = recorded;
  } else {
    plan = change.setPlan;
  }

  const updated = await tx.query(
    `INSERT INTO company_plans (org_id, plan_id, stripe_customer_id, stripe_subscription_id, last_event_at)
          VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (org_id) DO UPDATE
             SET plan_id = EXCLUDED.plan_id,
                 stripe_customer_id = COALESCE(EXCLUDED.stripe_customer_id, company_plans.stripe_customer_id),
                 stripe_subscription_id = COALESCE(EXCLUDED.stripe_subscription_id, company_plans.stripe_subscription_id),
                 last_event_at = EXCLUDED.last_event_at,
                 updated_at = now()
           WHERE company_plans.last_event_at <= EXCLUDED.last_event_at
       RETURNING plan_id`,
    [orgId, plan, change.customer, change.subscription, event.created],
  );
  if (updated.rowCount === 0) return "stale"; // an event newer than this one was already applied

  // The subscription ID now belongs to this company, so later subscription events find it.
  if (change.subscription && change.setPlan === "from_session") {
    await tx.query("INSERT INTO billing_refs (ref, kind, company, plan_id) VALUES ($1, 'subscription', $2, $3) ON CONFLICT (ref) DO NOTHING", [change.subscription, orgId, plan]);
  }
  return "applied";
}

/** Applies one verified event. Exported for the tests. */
export async function applyStripeEvent(env: BillingEnv, event: StripeEvent): Promise<WebhookOutcome> {
  const change = changeFor(event);
  if (!change) return "ignored";
  const orgId = await companyFor(env, change.ref);
  if (!orgId) return "unknown_company";

  const outcome = await forShared(orgId, env, (tx) => applyChange(tx, orgId, event, change));
  if (outcome === "applied") {
    // Put the new plan in the company's object at once; if this fails, its copy expires in 30 seconds.
    try {
      const limits = limitsOf(await readPlan(env, orgId));
      await companyUsage({ orgId, userId: "stripe" }).setPlan(limits);
    } catch {
      console.error("plan copy not refreshed", { org: orgId });
    }
  }
  return outcome;
}

/** POST /stripe/webhook. No sign-in: the signature is the proof. */
export async function handleStripeWebhook(request: Request, env: BillingEnv): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const raw = await request.text();
  if (!(await verifyStripeSignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET))) {
    return new Response("Bad signature", { status: 400 });
  }
  const parsed = EventSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) return new Response("Bad event", { status: 400 });
  try {
    const outcome = await applyStripeEvent(env, parsed.data);
    return Response.json({ received: true, outcome });
  } catch {
    // Stripe retries a 5xx, and the transaction was rolled back, so the retry applies it cleanly.
    return new Response("Try again", { status: 500 });
  }
}

// ---------------------------------------------------- run-time re-check

/**
 * For queued work (imports and reports): does the company's plan, right now,
 * still include heavy work? Read from Neon, not from the object's copy, so a
 * cancellation takes effect at the next check.
 */
export async function planStillAllowsHeavyWork(env: Pick<RouterEnv, "HYPERDRIVE">, orgId: string): Promise<boolean> {
  return (await readPlan(env, orgId)).monthly_heavy > 0;
}

// ------------------------------------------------------------- the pages

export function billingPage(kind: "done" | "cancelled"): Response {
  const body =
    kind === "done"
      ? "<h1>Thank you</h1><p>Stripe has your payment. Go back to your chat and ask for your plan: it changes as soon as Stripe confirms.</p>"
      : "<h1>Checkout cancelled</h1><p>Nothing was charged. Go back to your chat if you want to try again.</p>";
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stockroom billing</title><body style="font:16px system-ui;max-width:32rem;margin:4rem auto;padding:0 1rem">${body}`, {
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
