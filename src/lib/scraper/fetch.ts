/**
 * Polite fetch wrapper for upstream news sites.
 * - Identifies as "Kartawarta-Scraper" so admins can see who is hitting them.
 * - Hard timeout to keep cron predictable.
 * - Forwards a sane Accept-Language header for ID-first content negotiation.
 * - SSRF guard: blocks private/loopback/link-local hosts before any network I/O.
 */

import net from "node:net";
import dns from "node:dns/promises";

const DEFAULT_USER_AGENT =
  "Kartawarta-Scraper/1.0 (+https://kartawarta.com/kontak)";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;

/**
 * Returns true if an IPv4/IPv6 address belongs to a private, loopback,
 * link-local, CGNAT, or otherwise non-public range.
 */
export function isPrivateIp(ip: string): boolean {
  const cleaned = ip.trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!cleaned) return true;

  // Unwrap IPv4-mapped IPv6: dotted (::ffff:10.0.0.1) or hex (::ffff:7f00:1)
  let v4 = cleaned;
  if (cleaned.startsWith("::ffff:")) {
    const rest = cleaned.slice(7);
    if (net.isIPv4(rest)) {
      v4 = rest;
    } else {
      const hexMatch = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
      if (hexMatch) {
        const hi = parseInt(hexMatch[1], 16);
        const lo = parseInt(hexMatch[2], 16);
        v4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      }
    }
  } else if (cleaned.startsWith("::") && net.isIPv4(cleaned.slice(2))) {
    v4 = cleaned.slice(2);
  }

  if (net.isIPv4(v4)) {
    const [a, b] = v4.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true; // this-network / RFC1918 / loopback
    if (a === 169 && b === 254) return true; // link-local + cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
    if (a === 192 && b === 168) return true; // RFC1918
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (
    cleaned === "::1" ||
    cleaned === "::" ||
    /^0{1,4}(:0{1,4}){6}:0{0,3}[01]$/.test(cleaned)
  ) {
    return true;
  }
  if (/^fe[89ab][0-9a-f]?:/i.test(cleaned)) return true; // link-local fe80::/10
  if (/^f[cd][0-9a-f]{0,2}:/i.test(cleaned)) return true; // ULA fc00::/7
  if (/^ff[0-9a-f]{0,2}:/i.test(cleaned)) return true; // multicast ff00::/8
  return false;
}

/**
 * Returns true when the hostname resolves to a private/loopback/link-local
 * address that should never be reachable from a public scraper.
 */
export function isPrivateHost(host: string): boolean {
  const h = host.trim().replace(/^\[|\]$/g, "").split("%")[0].replace(/\.$/, "").toLowerCase();
  if (!h) return true;
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".local") ||
    h.endsWith(".internal")
  ) {
    return true;
  }
  if (net.isIP(h)) {
    return isPrivateIp(h);
  }
  // String-prefix checks for IPv4-like hostnames
  if (
    /^(0\.|10\.|127\.|169\.254\.|192\.168\.)/.test(h) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)
  ) {
    return true;
  }
  // IPv6 loopback / link-local / ULA prefixes
  if (h === "::1" || h === "::" || /^fe[89ab]/i.test(h) || /^f[cd]/i.test(h)) return true;
  return false;
}

/**
 * Async SSRF validation: enforces http/https, blocks private hosts/IPs, and
 * verifies DNS resolution never points to an internal/private IP.
 */
export async function assertPublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`SSRF_BLOCKED: non-http protocol ${parsed.protocol}`);
  }
  if (isPrivateHost(parsed.hostname)) {
    throw new Error(`SSRF_BLOCKED: private host disallowed (${parsed.hostname})`);
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "").split("%")[0].replace(/\.$/, "");
  if (!net.isIP(host)) {
    let addrs: { address: string }[];
    try {
      addrs = await dns.lookup(host, { all: true });
    } catch {
      throw new Error(`SSRF_BLOCKED: unresolvable host (${host})`);
    }
    if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
      throw new Error(`SSRF_BLOCKED: host resolves to private IP (${host})`);
    }
  }
  return parsed;
}

/**
 * Fetch wrapper with redirect: "manual" that validates every redirect hop
 * against assertPublicUrl() before following it.
 */
export async function safeFetch(
  url: string,
  init: RequestInit = {},
  maxRedirects = MAX_REDIRECTS,
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = url;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertPublicUrl(currentUrl);
    const response = await fetch(currentUrl, {
      ...init,
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      const loc = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!loc) {
        return { response, finalUrl: currentUrl };
      }
      if (hop === maxRedirects) {
        throw new Error(`Too many redirects (>${maxRedirects}) for ${url}`);
      }
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }
    return { response, finalUrl: currentUrl };
  }
  throw new Error(`Too many redirects for ${url}`);
}

export interface FetchHtmlOptions {
  userAgent?: string;
  timeoutMs?: number;
  /** Override Accept-Language; default `id-ID,id;q=0.9,en;q=0.5`. */
  acceptLanguage?: string;
}

export async function fetchHtml(
  url: string,
  options: FetchHtmlOptions = {},
): Promise<{ html: string; finalUrl: string; contentType: string }> {
  // SSRF guard — must run before any network call.
  await assertPublicUrl(url);

  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  try {
    const { response, finalUrl } = await safeFetch(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": options.userAgent ?? DEFAULT_USER_AGENT,
        Accept:
          "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language":
          options.acceptLanguage ?? "id-ID,id;q=0.9,en;q=0.5",
      },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }
    const contentType = response.headers.get("content-type") || "";
    if (!/html|xml/i.test(contentType)) {
      throw new Error(`Unexpected content-type: ${contentType}`);
    }
    const html = await response.text();
    return {
      html,
      finalUrl: response.url || finalUrl,
      contentType,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function userAgent(): string {
  return DEFAULT_USER_AGENT;
}
