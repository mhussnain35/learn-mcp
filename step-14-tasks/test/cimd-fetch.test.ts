import { describe, expect, it } from "vitest";
import { checkMetadataUrl, createClientMetadataFetch } from "../src/cimd-fetch";

const DOC = "https://client.example.com/oauth/client.json";

function fakeFetch(status: number) {
  const calls: RequestInit[] = [];
  const fn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(init ?? {});
    const headers = status >= 300 && status < 400 && status !== 304 ? { location: "https://evil.example/" } : undefined;
    return new Response(status === 304 || status === 204 ? null : "{}", { status, headers });
  }) as typeof fetch;
  return { fn, calls };
}

describe("CIMD fetch transport", () => {
  for (const status of [301, 302, 303, 307, 308]) {
    it(`does not follow a ${status} redirect`, async () => {
      const { fn, calls } = fakeFetch(status);
      const res = await createClientMetadataFetch(fn)(DOC);
      expect(calls[0].redirect).toBe("manual");
      expect(res.status).toBe(status);
      expect(calls).toHaveLength(1);
    });
  }

  it("lets 304 Not Modified through for cache revalidation", async () => {
    const { fn, calls } = fakeFetch(304);
    const res = await createClientMetadataFetch(fn)(DOC, { headers: { "if-none-match": '"abc"' } });
    expect(res.status).toBe(304);
    expect(new Headers(calls[0].headers).get("if-none-match")).toBe('"abc"');
  });

  it("passes a normal 200 through", async () => {
    const { fn } = fakeFetch(200);
    expect((await createClientMetadataFetch(fn)(DOC)).status).toBe(200);
  });

  it.each([
    ["http://client.example.com/c.json", "https"],
    ["https://127.0.0.1/c.json", "IP"],
    ["https://[::1]/c.json", "IP"],
    ["https://2130706433/c.json", "IP"],
    ["https://localhost/c.json", "localhost"],
    ["https://metadata/c.json", "single-label"],
    ["https://user:pw@client.example.com/c.json", "credentials"],
    ["https://client.example.com:8443/c.json", "port"],
  ])("refuses %s", async (url, reason) => {
    expect(checkMetadataUrl(url)).toContain(reason);
    const { fn, calls } = fakeFetch(200);
    await expect(createClientMetadataFetch(fn)(url)).rejects.toThrow(/Refusing/);
    expect(calls).toHaveLength(0);
  });
});
