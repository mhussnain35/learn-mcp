import { DurableObject } from "cloudflare:workers";

/** What a plan allows each month. The numbers come from the plans table in Neon. */
export interface PlanLimits {
  planId: string;
  monthlyCalls: number;
  monthlyHeavy: number;
}

export interface UsageCounts {
  period: string;
  calls: number;
  heavy: number;
}

export type ConsumeResult =
  | { allowed: true; usage: UsageCounts }
  | { allowed: false; reason: "calls" | "heavy"; usage: UsageCounts };

interface PlanSnapshot extends PlanLimits {
  /** When this copy was read from Neon (ms). It is trusted for PLAN_TTL_MS. */
  readAt: number;
}

const USAGE = "usage";
const PLAN = "plan";
/** A plan read from Neon is trusted this long. A webhook replaces it at once. */
export const PLAN_TTL_MS = 30_000;

/** "2026-12" for a time in UTC. One period is one calendar month. */
export function periodOf(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

/**
 * One of these per company, named "org:<orgId>" from the verified token
 * (src/user-state-client.ts). It holds a copy of the company's plan and the
 * month's usage. Every call from every member of one company reaches this one
 * object, which runs one call at a time, so twenty calls at once can't all
 * read the same old count and slip past the limit.
 */
export class CompanyUsage extends DurableObject {
  async getPlan(now = Date.now()): Promise<PlanLimits | null> {
    const snap = await this.ctx.storage.get<PlanSnapshot>(PLAN);
    if (!snap || now - snap.readAt > PLAN_TTL_MS) return null;
    return { planId: snap.planId, monthlyCalls: snap.monthlyCalls, monthlyHeavy: snap.monthlyHeavy };
  }

  /** Stores the plan just read from Neon, or just changed by a webhook. */
  async setPlan(plan: PlanLimits, now = Date.now()): Promise<void> {
    await this.ctx.storage.put<PlanSnapshot>(PLAN, { ...plan, readAt: now });
  }

  /** Forgets the stored plan, so the next call reads Neon. */
  async forgetPlan(): Promise<void> {
    await this.ctx.storage.delete(PLAN);
  }

  async usage(now = Date.now()): Promise<UsageCounts> {
    const period = periodOf(now);
    const stored = await this.ctx.storage.get<UsageCounts>(USAGE);
    return stored && stored.period === period ? stored : { period, calls: 0, heavy: 0 };
  }

  /**
   * Counts one call (and one heavy run, for a report or import) against the
   * limits, or refuses without counting. A new month starts a new count.
   */
  async consume(limits: PlanLimits, heavy: boolean, now = Date.now()): Promise<ConsumeResult> {
    // Calls wait in line here, so each one reads the count the one before it wrote,
    // whatever the runtime does between a storage read and a storage write.
    const run = this.queue.then(() => this.consumeNow(limits, heavy, now));
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  private queue: Promise<void> = Promise.resolve();

  private async consumeNow(limits: PlanLimits, heavy: boolean, now: number): Promise<ConsumeResult> {
    const usage = await this.usage(now);
    if (usage.calls >= limits.monthlyCalls) return { allowed: false, reason: "calls", usage };
    if (heavy && usage.heavy >= limits.monthlyHeavy) return { allowed: false, reason: "heavy", usage };
    const next = { ...usage, calls: usage.calls + 1, heavy: usage.heavy + (heavy ? 1 : 0) };
    await this.ctx.storage.put(USAGE, next);
    return { allowed: true, usage: next };
  }
}
