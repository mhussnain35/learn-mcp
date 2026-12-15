import { DurableObject } from "cloudflare:workers";

/** At most this many write-tool calls per user in any 60 seconds. */
export const RATE_LIMIT = { max: 20, windowMs: 60_000 } as const;
/** A draft nobody touched for this long is deleted by the object's alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_DRAFT_LINES = 20;

export interface DraftItem {
  productId: string;
  quantity: number;
}

export interface Draft {
  /** Fixed when the draft is first made; the saved order's ID comes from it, so a retry can't save twice. */
  id: string;
  customerId: string | null;
  notes: string;
  items: DraftItem[];
  updatedAt: number;
}

export type RateResult = { allowed: true; remaining: number } | { allowed: false; retryAfterSeconds: number };

const DRAFT = "draft";
const CALLS = "calls";
const DELIVERED = "delivered-events";
/** How many delivered event IDs a user's object remembers, to ignore a copy delivered twice. */
export const DELIVERED_MEMORY = 200;

/**
 * One of these per signed-in user, named "org:<orgId>:user:<userId>" from the
 * verified token (src/user-state-client.ts). It holds the user's draft order
 * and their write-call count. Every request for one name reaches this one
 * object, which runs one call at a time, so two parallel calls can't both
 * read the same old count.
 */
export class UserState extends DurableObject {
  async getDraft(): Promise<Draft | null> {
    return (await this.ctx.storage.get<Draft>(DRAFT)) ?? null;
  }

  /** Adds a line (or adds to its quantity) and returns the draft. */
  async addItem(
    item: DraftItem,
    options: { customerId?: string; notes?: string } = {},
    now = Date.now(),
  ): Promise<Draft> {
    const draft = (await this.getDraft()) ?? { id: crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase(), customerId: null, notes: "", items: [], updatedAt: now };
    const line = draft.items.find((i) => i.productId === item.productId);
    if (line) line.quantity = Math.min(1000, line.quantity + item.quantity);
    else if (draft.items.length >= MAX_DRAFT_LINES) throw new Error(`A draft can have ${MAX_DRAFT_LINES} lines at most.`);
    else draft.items.push({ ...item });
    if (options.customerId) draft.customerId = options.customerId;
    if (options.notes !== undefined) draft.notes = options.notes;
    draft.updatedAt = now;
    await this.ctx.storage.put(DRAFT, draft);
    await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
    return draft;
  }

  async clearDraft(): Promise<boolean> {
    const had = (await this.getDraft()) !== null;
    await this.ctx.storage.delete(DRAFT);
    await this.ctx.storage.deleteAlarm();
    return had;
  }

  /** Clears the draft only if it is still this one (a new draft started meanwhile stays). */
  async clearDraftIfId(id: string): Promise<boolean> {
    const draft = await this.getDraft();
    if (!draft || draft.id !== id) return false;
    return this.clearDraft();
  }

  /** Counts one write call, or says how long to wait. A sliding window, exact per user. */
  async checkRate(now = Date.now()): Promise<RateResult> {
    const recent = ((await this.ctx.storage.get<number[]>(CALLS)) ?? []).filter((t) => t > now - RATE_LIMIT.windowMs);
    if (recent.length >= RATE_LIMIT.max) {
      await this.ctx.storage.put(CALLS, recent);
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((recent[0] + RATE_LIMIT.windowMs - now) / 1000)) };
    }
    recent.push(now);
    await this.ctx.storage.put(CALLS, recent);
    return { allowed: true, remaining: RATE_LIMIT.max - recent.length };
  }

  /**
   * Remembers that an event was delivered to this user. Returns true the first
   * time and false for a copy of the same event ID, so a delivery that runs
   * twice (queues deliver at least once) does no harm.
   */
  async recordDelivery(eventId: string): Promise<boolean> {
    const seen = (await this.ctx.storage.get<string[]>(DELIVERED)) ?? [];
    if (seen.includes(eventId)) return false;
    seen.push(eventId);
    await this.ctx.storage.put(DELIVERED, seen.slice(-DELIVERED_MEMORY));
    return true;
  }

  /** Deletes the draft if nobody touched it for 24 hours; returns whether it did. */
  async expireStaleDraft(now = Date.now()): Promise<boolean> {
    const draft = await this.getDraft();
    if (!draft) return false;
    if (now - draft.updatedAt < DRAFT_TTL_MS) {
      await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_TTL_MS);
      return false;
    }
    await this.ctx.storage.delete(DRAFT);
    return true;
  }

  async alarm(): Promise<void> {
    await this.expireStaleDraft();
  }
}
