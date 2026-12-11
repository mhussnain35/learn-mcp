/**
 * Fetch transport for Client ID Metadata Documents (CIMD) on Cloudflare Workers.
 *
 * Better Auth's `cimd()` plugin needs the app to supply this, because a CIMD
 * `client_id` is a URL that anyone can make us fetch. Better Auth's own
 * `@better-auth/cimd/node` transport uses Node's DNS and HTTPS modules, which
 * Workers don't have, so we write a Workers version.
 *
 * What it guarantees:
 * - HTTPS only, on the default port, with no credentials in the URL.
 * - IP-literal hosts are refused (a real client publishes its document on a
 *   domain name), and so are `localhost` and single-label hosts.
 * - Redirects are never followed: 301, 302, 303, 307 and 308 come back as
 *   they are, and the plugin rejects them. 304 Not Modified passes through, because
 *   the plugin revalidates a cached document with `If-None-Match`.
 * - A short timeout, so a slow host can't hold a request open.
 *
 * What Workers can't do: resolve DNS once and pin the connection to that
 * address. A Worker's outbound fetch leaves from Cloudflare's network, not from
 * a private network we own, so there is no internal service a rebinding trick
 * could reach. That is the trade-off we accept, and NOTES.md records it.
 */

const TIMEOUT_MS = 5_000;

function isIpLiteral(hostname: string): boolean {
  // IPv6 literals arrive in brackets; IPv4 literals are four dotted numbers.
  // Also catch numeric forms such as "2130706433" or "0x7f.1".
  if (hostname.startsWith("[")) return true;
  if (/^[0-9.]+$/.test(hostname)) return true;
  if (/^(0x[0-9a-f]+\.?)+$/i.test(hostname)) return true;
  return false;
}

/** Reasons a URL may not be fetched, or null when it is allowed. */
export function checkMetadataUrl(input: string): string | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return "not a valid URL";
  }
  if (url.protocol !== "https:") return "only https URLs are allowed";
  if (url.username || url.password) return "credentials in the URL are not allowed";
  if (url.port && url.port !== "443") return "only the default https port is allowed";
  const host = url.hostname.toLowerCase();
  if (isIpLiteral(host)) return "IP address hosts are not allowed";
  if (host === "localhost" || host.endsWith(".localhost")) return "localhost is not allowed";
  if (!host.includes(".")) return "single-label hosts are not allowed";
  if (host.endsWith(".internal") || host.endsWith(".local")) return "internal hosts are not allowed";
  return null;
}

/**
 * Factory so tests can pass a fake `fetch`. Production code uses the
 * default export `fetchClientMetadataResource`.
 */
export function createClientMetadataFetch(
  baseFetch: typeof fetch = fetch,
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  return async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;

    const problem = checkMetadataUrl(url);
    if (problem) {
      throw new TypeError(`Refusing to fetch client metadata from ${url}: ${problem}`);
    }

    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;

    const response = await baseFetch(url, {
      ...init,
      redirect: "manual",
      signal,
    });

    // `redirect: "manual"` means a 3xx comes back as itself and is never
    // followed. The cimd() plugin then rejects it as a terminal failure,
    // the same way Better Auth's Node transport hands redirects back.
    // 304 Not Modified is not a redirect and passes through untouched.
    return response;
  };
}

export const fetchClientMetadataResource = createClientMetadataFetch();
