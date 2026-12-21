/**
 * Business events (step 15): order.created and sales.threshold_reached.
 *
 * The path of an event:
 *   1. create_order (or submit_draft) writes the order AND an `event_outbox`
 *      row in one transaction (the transactional outbox), so a rolled-back
 *      order sends nothing and a crash after the commit loses nothing.
 *   2. After the commit the Worker puts {orgId, eventId} on a Queue, so a slow
 *      client never holds up the tool call. Rows the queue never got are sent
 *      again later (republishPending).
 *   3. The queue consumer loads the event in its own company, finds the
 *      subscribers of that company, checks each is still a member, remembers
 *      the delivery in the user's UserState object (a copy delivered twice is
 *      ignored by event ID) and, for webhook subscribers, POSTs a signed copy.
 *   4. list_recent_events reads the same outbox, for clients that do not
 *      support Events yet.
 *
 * Payloads are small and carry IDs and totals, never full records or personal
 * data. The customer name is the one free-text field, so it is cleaned and
 * clients must treat it as data.
 */
import type { Client } from "pg";
import { z } from "zod";
import { currentRole } from "./context";
import type { CreatedOrder } from "./orders";
import { withSpan } from "./observability";
import { forTenant, placementFor, type RouterEnv } from "./router";
import { userState } from "./user-state-client";

// Step 18: queue names are "<worker>-events" and "<worker>-events-dlq", so staging
// and production each have their own. Code matches on the ending, never the full name.
export const isEventsDlq = (queue: string) => queue.endsWith("-events-dlq");
export const isEventsQueue = (queue: string) => queue.endsWith("-events") || isEventsDlq(queue);

export const EVENT_TYPES = ["order.created", "sales.threshold_reached"] as const;
export type EventType = (typeof EVENT_TYPES)[number];
export const DEFAULT_THRESHOLD = 100000;

export const EventSchema = z.object({
  eventId: z.string(),
  type: z.enum(EVENT_TYPES),
  occurredAt: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type BusinessEvent = z.infer<typeof EventSchema>;

/** What goes on the queue: the company and the event, nothing else. */
export const EventMessageSchema = z.object({ orgId: z.string().min(1).max(128), eventId: z.string().min(1).max(100) });
export type EventMessage = z.infer<typeof EventMessageSchema>;

export type EventsEnv = RouterEnv & { AUTH_DB: D1Database; EVENTS_QUEUE: Queue<EventMessage> };

type OutboxRow = { event_id: string; type: EventType; payload: Record<string, unknown>; created_at: Date | string };
const toEvent = (r: OutboxRow): BusinessEvent => ({
  eventId: r.event_id,
  type: r.type,
  occurredAt: new Date(r.created_at).toISOString(),
  data: r.payload,
});

/** Plain text only: no control characters, at most 80 characters. */
export function cleanName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
}

async function addEvent(tx: Client, orgId: string, eventId: string, type: EventType, payload: Record<string, unknown>): Promise<BusinessEvent | null> {
  const { rows } = await tx.query<OutboxRow>(
    `INSERT INTO event_outbox (org_id, event_id, type, payload) VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (org_id, event_id) DO NOTHING RETURNING event_id, type, payload, created_at`,
    [orgId, eventId, type, JSON.stringify(payload)],
  );
  return rows[0] ? toEvent(rows[0]) : null;
}

/**
 * Runs inside the order's own transaction. The event IDs come from what
 * happened (the order ID, the month), so saving the same order twice, as a
 * retried submit_draft does, makes each event once.
 */
export async function recordOrderEvents(tx: Client, orgId: string, order: CreatedOrder): Promise<BusinessEvent[]> {
  const made: BusinessEvent[] = [];
  const created = await addEvent(tx, orgId, `evt_order_${order.orderId}`, "order.created", {
    orderId: order.orderId,
    orderDate: order.orderDate,
    totalPkr: order.total,
    customerName: cleanName(order.customer),
    suggestedNextTool: "get_sales_summary",
  });
  if (created) made.push(created);

  const month = order.orderDate.slice(0, 7);
  const settings = await tx.query<{ t: string }>("SELECT sales_threshold::text AS t FROM company_settings WHERE org_id = $1", [orgId]);
  const threshold = settings.rows[0] ? Number(settings.rows[0].t) : DEFAULT_THRESHOLD;
  if (threshold > 0) {
    const sold = await tx.query<{ total: number }>(
      `SELECT coalesce(round(sum(oi.quantity * oi.unit_price), 2), 0)::float8 AS total
         FROM orders o JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
        WHERE o.org_id = $1 AND to_char(o.order_date, 'YYYY-MM') = $2`,
      [orgId, month],
    );
    const total = sold.rows[0].total;
    if (total >= threshold) {
      const eventId = `evt_threshold_${month}`;
      const claimed = await tx.query(
        "INSERT INTO monthly_threshold_alerts (org_id, month_key, event_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING month_key",
        [orgId, month, eventId],
      );
      // Only the order that first crosses the line sends the event, once a month.
      if (claimed.rowCount) {
        const reached = await addEvent(tx, orgId, eventId, "sales.threshold_reached", {
          month,
          totalPkr: total,
          thresholdPkr: threshold,
          suggestedNextTool: "generate_sales_report",
        });
        if (reached) made.push(reached);
      }
    }
  }
  return made;
}

/** After the commit: hand the events to the queue. A failure here loses nothing, the outbox row is still there. */
export async function publishEvents(env: EventsEnv, orgId: string, events: Array<Pick<BusinessEvent, "eventId">>, traceId?: string): Promise<void> {
  if (events.length === 0) return;
  try {
    await withSpan("queue.publish_events", traceId, () => env.EVENTS_QUEUE.sendBatch(events.map((e) => ({ body: { orgId, eventId: e.eventId } }))));
  } catch (error) {
    console.error("event publish failed, the outbox keeps it", { code: (error as { code?: string }).code ?? "unknown" });
  }
}

/** Events the queue never got (a failed send after the commit), older than half a minute. */
export async function republishPending(env: EventsEnv, ctx: { orgId: string; database: string; requestId?: string }): Promise<number> {
  try {
    const rows = await forTenant(ctx, env, async (tx) =>
      (await tx.query<{ event_id: string }>(
        "SELECT event_id FROM event_outbox WHERE org_id = $1 AND published_at IS NULL AND created_at < now() - interval '30 seconds' ORDER BY created_at LIMIT 20",
        [ctx.orgId],
      )).rows,
    );
    await publishEvents(env, ctx.orgId, rows.map((r) => ({ eventId: r.event_id })), ctx.requestId);
    return rows.length;
  } catch {
    return 0;
  }
}

// -------------------------------------------------------------- webhooks

const PRIVATE_V4 = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

/**
 * A webhook URL must be https, on a public name, with no login in it and no
 * custom port. IP addresses are refused outright (a name can be checked, a raw
 * address is how people reach internal hosts), and delivery never follows a
 * redirect. Returns the reason it is refused, or null.
 */
export function webhookProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That is not a valid URL.";
  }
  if (url.protocol !== "https:") return "The webhook URL must start with https://.";
  if (url.username || url.password) return "The webhook URL must not contain a user name or password.";
  if (url.port && url.port !== "443") return "The webhook URL must use the standard https port.";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[") || /^[\d.]+$/.test(host) || PRIVATE_V4.test(host)) return "The webhook URL must use a host name, not an IP address.";
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|lan|home|corp|test|invalid)$/.test(host)) {
    return "The webhook URL must be a public host name.";
  }
  return null;
}

async function sign(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, "0")).join("");
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

async function sendWebhook(url: string, secret: string, event: BusinessEvent, fetchImpl: Fetch): Promise<boolean> {
  if (webhookProblem(url)) return false;
  const body = JSON.stringify(event);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await sign(secret, `${timestamp}.${body}`);
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-stockroom-event-id": event.eventId,
        "x-stockroom-timestamp": timestamp,
        "x-stockroom-signature": `sha256=${signature}`,
      },
      body,
      signal: AbortSignal.timeout(5000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------ subscriptions

export const SubscriptionSchema = z.object({
  types: z.array(z.enum(EVENT_TYPES)),
  delivery: z.enum(["poll", "webhook"]),
  webhookUrl: z.string().nullable(),
  signingSecret: z.string().nullable().describe("Shown once, when the webhook subscription is made."),
});

export async function subscribe(
  tx: Client,
  orgId: string,
  userId: string,
  types: readonly EventType[],
  delivery: "poll" | "webhook",
  webhookUrl: string | null,
): Promise<z.infer<typeof SubscriptionSchema>> {
  const secret = delivery === "webhook" ? Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("") : null;
  await tx.query(
    `INSERT INTO event_subscriptions (org_id, user_id, event_types, delivery, webhook_url, signing_secret)
     VALUES ($1, $2, $3::text[], $4, $5, $6)
     ON CONFLICT (org_id, user_id) DO UPDATE SET event_types = $3::text[], delivery = $4, webhook_url = $5, signing_secret = $6`,
    [orgId, userId, [...new Set(types)], delivery, delivery === "webhook" ? webhookUrl : null, secret],
  );
  return { types: [...new Set(types)], delivery, webhookUrl: delivery === "webhook" ? webhookUrl : null, signingSecret: secret };
}

export async function unsubscribe(tx: Client, orgId: string, userId: string): Promise<boolean> {
  const res = await tx.query("DELETE FROM event_subscriptions WHERE org_id = $1 AND user_id = $2", [orgId, userId]);
  return (res.rowCount ?? 0) > 0;
}

export async function recentEvents(tx: Client, orgId: string, type: EventType | undefined, limit: number): Promise<BusinessEvent[]> {
  const { rows } = await tx.query<OutboxRow>(
    `SELECT event_id, type, payload, created_at FROM event_outbox
      WHERE org_id = $1 AND ($2::text IS NULL OR type = $2) ORDER BY created_at DESC, event_id DESC LIMIT $3`,
    [orgId, type ?? null, limit],
  );
  return rows.map(toEvent);
}

// ------------------------------------------------------------ the consumer

/** Delivers one event to the subscribers of its company. Returns how many new deliveries were made. */
export async function processEventMessage(env: EventsEnv, message: EventMessage, fetchImpl: Fetch = fetch): Promise<number> {
  const { database } = await placementFor(env, message.orgId);
  const ctx = { orgId: message.orgId, database };
  const loaded = await forTenant(ctx, env, async (tx) => {
    const found = await tx.query<OutboxRow>(
      "SELECT event_id, type, payload, created_at FROM event_outbox WHERE org_id = $1 AND event_id = $2",
      [message.orgId, message.eventId],
    );
    if (found.rowCount === 0) return null;
    const subs = await tx.query<{ user_id: string; delivery: "poll" | "webhook"; webhook_url: string | null; signing_secret: string | null }>(
      "SELECT user_id, delivery, webhook_url, signing_secret FROM event_subscriptions WHERE org_id = $1 AND $2 = ANY(event_types)",
      [message.orgId, found.rows[0].type],
    );
    return { event: toEvent(found.rows[0]), subs: subs.rows };
  });
  if (!loaded) return 0;

  let delivered = 0;
  for (const sub of loaded.subs) {
    // Delivery is an action for a person: check they still belong to the company right now.
    const role = await currentRole(env.AUTH_DB, sub.user_id, message.orgId);
    if (!role) {
      await forTenant(ctx, env, (tx) => unsubscribe(tx, message.orgId, sub.user_id));
      continue;
    }
    const first = await userState({ orgId: message.orgId, userId: sub.user_id }).recordDelivery(loaded.event.eventId);
    if (!first) continue; // a copy of an event this user already got
    delivered += 1;
    if (sub.delivery === "webhook" && sub.webhook_url && sub.signing_secret) {
      const ok = await sendWebhook(sub.webhook_url, sub.signing_secret, loaded.event, fetchImpl);
      if (!ok) console.error("webhook delivery failed", { org: message.orgId, event: loaded.event.eventId });
    }
  }
  await forTenant(ctx, env, (tx) => tx.query("UPDATE event_outbox SET published_at = coalesce(published_at, now()) WHERE org_id = $1 AND event_id = $2", [message.orgId, message.eventId]));
  return delivered;
}

/** The Worker's queue() handler for the events queue and its dead-letter queue. */
export async function handleEventsQueue(batch: MessageBatch<unknown>, env: EventsEnv): Promise<void> {
  const dead = isEventsDlq(batch.queue);
  for (const message of batch.messages) {
    const parsed = EventMessageSchema.safeParse(message.body);
    if (!parsed.success) {
      console.error("event message dropped: not a valid event message");
      message.ack();
      continue;
    }
    if (dead) {
      // The event is still in the outbox and in list_recent_events.
      console.error("event delivery gave up", { org: parsed.data.orgId, event: parsed.data.eventId });
      message.ack();
      continue;
    }
    try {
      await processEventMessage(env, parsed.data);
      message.ack();
    } catch (error) {
      console.error("event delivery failed, will retry", { attempt: message.attempts, code: (error as { code?: string }).code ?? "unknown" });
      message.retry({ delaySeconds: Math.min(60, 5 * message.attempts) });
    }
  }
}
