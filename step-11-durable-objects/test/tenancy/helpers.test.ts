/// <reference types="@cloudflare/vitest-plugin/types" />
import { describe, expect, it } from "vitest";
import { envelopeOf, tenantKey, tenantObjectName } from "../../src/tenant";

const a = { orgId: "orgA123", userId: "userA1", requestId: "req-1" };
const b = { orgId: "orgB456", userId: "userA1", requestId: "req-2" };

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(a, "settings")).toBe("org:orgA123:settings");
    expect(tenantKey(a, "notes", "n1")).toBe("org:orgA123:notes:n1");
  });

  it("never gives two companies the same key", () => {
    expect(tenantKey(a, "settings")).not.toBe(tenantKey(b, "settings"));
  });

  it("refuses parts that could fake a separator or reach another company", () => {
    expect(() => tenantKey(a, "x:org:orgB456")).toThrow();
    expect(() => tenantKey(a, "")).toThrow();
    expect(() => tenantKey(a, "../settings")).toThrow();
    expect(() => tenantKey({ orgId: "orgA:org:orgB" }, "settings")).toThrow();
    expect(() => tenantKey(a)).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names per-user state inside the company, and company state by the company alone", () => {
    expect(tenantObjectName(a)).toBe("org:orgA123:user:userA1");
    expect(tenantObjectName(a, "company")).toBe("org:orgA123");
    // Same user, two companies: two different objects.
    expect(tenantObjectName(a)).not.toBe(tenantObjectName(b));
  });
});

describe("TenantEnvelope", () => {
  it("carries exactly the company, user and request, nothing from tool input", () => {
    expect(envelopeOf({ ...a, role: "admin", tier: "shared", database: "HYPERDRIVE" } as never)).toEqual({
      orgId: "orgA123",
      userId: "userA1",
      requestId: "req-1",
    });
  });
});
