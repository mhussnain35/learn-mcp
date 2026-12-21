/// <reference types="@cloudflare/vitest-plugin/types" />
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { seedInventory } from "../db/seed-inventory";
import { errorTypeOf, logToolCall, withSpan } from "../src/observability";
import { callToolRaw, connectNewUser, orgOf, registerClient } from "./helpers";
import { env } from "cloudflare:workers";
import { Client } from "pg";

/** Every JSON log line the Worker wrote while the spy was on. */
type Line = Record<string, unknown>;
const lines = (spy: { mock: { calls: unknown[][] } }): Line[] =>
  spy.mock.calls
    .map((c) => String(c[0]))
    .filter((s) => s.startsWith("{"))
    .map((s) => JSON.parse(s) as Line);

afterEach(() => vi.restoreAllMocks());

describe("log helpers", () => {
  it("logToolCall writes one JSON line with the fields we search on", () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    logToolCall({ tool: "list_stock", orgId: "o1", userId: "u1", traceId: "t1", durationMs: 12, outcome: "ok", argKeys: ["limit"] });
    expect(lines(spy)).toEqual([
      { event: "tool_call", tool: "list_stock", orgId: "o1", userId: "u1", traceId: "t1", durationMs: 12, outcome: "ok", argKeys: ["limit"] },
    ]);
  });

  it("errorTypeOf keeps the code and drops the message", () => {
    expect(errorTypeOf("RATE_LIMITED: you can make 20 changes a minute")).toBe("RATE_LIMITED");
    expect(errorTypeOf("CONFIRMATION_REQUIRED: this will remove someone")).toBe("CONFIRMATION_REQUIRED");
    expect(errorTypeOf("Item not found: itm_999")).toBe("tool_error");
    expect(errorTypeOf(undefined)).toBe("tool_error");
  });

  it("withSpan times the work, logs under the trace ID and returns the result", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const out = await withSpan("db.forTenant", "trace-1", async () => 42);
    expect(out).toBe(42);
    const [span] = lines(spy);
    expect(span).toMatchObject({ event: "span", name: "db.forTenant", traceId: "trace-1", ok: true });
    expect(typeof span.durationMs).toBe("number");
  });

  it("withSpan logs a failure by error type only, then rethrows", async () => {
    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    const boom = Object.assign(new Error("password=hunter2 postgres://u:p@host/db"), { code: "57P01" });
    await expect(withSpan("db.forTenant", "trace-2", async () => { throw boom; })).rejects.toBe(boom);
    const [span] = lines(spy);
    expect(span).toMatchObject({ ok: false, errorType: "57P01", traceId: "trace-2" });
    expect(JSON.stringify(span)).not.toMatch(/hunter2|postgres:/);
  });
});

describe("logs from real tool calls", () => {
  let token: string;
  let orgId: string;

  beforeAll(async () => {
    const { token: t } = await connectNewUser(await registerClient(), "obs-a@example.com");
    token = t;
    orgId = orgOf(t);
    const owner = new Client({ connectionString: env.OWNER_DATABASE_URL });
    owner.on("error", () => {});
    await owner.connect();
    try {
      await seedInventory(owner, orgId, "a");
    } finally {
      await owner.end();
    }
  });

  it("a successful call logs the tool, company, outcome and timing", async () => {
    const spy = vi.spyOn(console, "log");
    await callToolRaw(token, "get_company_settings", {});
    const call = lines(spy).find((l) => l.event === "tool_call" && l.tool === "get_company_settings");
    expect(call).toMatchObject({ orgId, outcome: "ok", argKeys: [] });
    expect(typeof call!.userId).toBe("string");
    expect(typeof call!.traceId).toBe("string");
    expect(typeof call!.durationMs).toBe("number");
  });

  it("logs argument names, never their values", async () => {
    const spy = vi.spyOn(console, "log");
    const secretish = "item-Bearer-abcdefgh12345678-password=hunter2";
    await callToolRaw(token, "list_stock", { search: secretish, limit: 5 });
    const all = spy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(all).not.toContain(secretish);
    expect(all).not.toContain("hunter2");
    const call = lines(spy).find((l) => l.event === "tool_call" && l.tool === "list_stock");
    expect(call!.argKeys).toEqual(["search", "low_only", "limit"]);
  });

  it("an error result logs its error type, not its message", async () => {
    const spy = vi.spyOn(console, "log");
    // A destructive tool's first call is a challenge: logged as an error with its code only.
    await callToolRaw(token, "remove_member", { email: "nobody@example.com" });
    const call = lines(spy).find((l) => l.event === "tool_call" && l.tool === "remove_member");
    expect(call).toMatchObject({ outcome: "error", errorType: "CONFIRMATION_REQUIRED" });
    expect(JSON.stringify(call)).not.toContain("nobody@example.com");
  });

  it("every tool call is timed in a database span under the same trace ID", async () => {
    const spy = vi.spyOn(console, "log");
    await callToolRaw(token, "list_stock", { limit: 1 });
    const all = lines(spy);
    const call = all.find((l) => l.event === "tool_call" && l.tool === "list_stock")!;
    const spans = all.filter((l) => l.event === "span" && l.name === "db.forTenant" && l.traceId === call.traceId);
    expect(spans.length).toBeGreaterThan(0);
  });
});
