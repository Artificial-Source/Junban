const BLOCKED_HOSTNAMES = new Set(["localhost", "0.0.0.0"]);
const DEFAULT_PLUGIN_NETWORK_TIMEOUT_MS = 30_000;

export interface NetworkUrlValidationOptions {
  context: string;
  requireHttps?: boolean;
}

export interface ResolvedNetworkAddress {
  address: string;
  family: 4 | 6;
}

export interface ResolvedOutboundNetworkUrl {
  url: URL;
  addresses: ResolvedNetworkAddress[];
}

function normalizeHostname(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/^\[/, "")
    .replace(/\]$/, "")
    .replace(/\.$/, "");
}

function isBlockedIpv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;

  const [a, b, c, d] = nums;
  if (a === 0) return true; // current network
  if (a === 10) return true; // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay anycast
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark testing
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast, reserved, broadcast
  return a === 255 && b === 255 && c === 255 && d === 255;
}

function ipv6Hextets(host: string): number[] {
  return host
    .split(":")
    .filter((segment) => segment.length > 0)
    .map((segment) => (/^[0-9a-f]{1,4}$/i.test(segment) ? Number.parseInt(segment, 16) : NaN));
}

function mappedIpv4FromIpv6(host: string): string | null {
  const lower = host.toLowerCase();
  if (!lower.startsWith("::ffff:")) return null;

  const mapped = lower.slice("::ffff:".length);
  if (!mapped) return null;

  if (mapped.includes(".")) {
    return isBlockedIpv4(mapped) ? mapped : null;
  }

  const hexParts = mapped.split(":");
  if (hexParts.length !== 2) return null;
  if (!hexParts.every((part) => /^[0-9a-f]{1,4}$/i.test(part))) return null;

  const hi = Number.parseInt(hexParts[0], 16);
  const lo = Number.parseInt(hexParts[1], 16);
  if ([hi, lo].some((n) => !Number.isFinite(n) || n < 0 || n > 0xffff)) return null;

  const a = (hi >> 8) & 0xff;
  const b = hi & 0xff;
  const c = (lo >> 8) & 0xff;
  const d = lo & 0xff;
  const ipv4 = `${a}.${b}.${c}.${d}`;
  return isBlockedIpv4(ipv4) ? ipv4 : null;
}

function isBlockedIpv6(host: string): boolean {
  if (host === "::1" || host === "::") return true;

  const hextets = ipv6Hextets(host);
  const [firstHextet, secondHextet] = hextets;
  if (firstHextet !== undefined && Number.isFinite(firstHextet)) {
    if (firstHextet >= 0xfe80 && firstHextet <= 0xfebf) return true; // link-local
    if (firstHextet >= 0xfc00 && firstHextet <= 0xfdff) return true; // unique local
    if (firstHextet >= 0xff00 && firstHextet <= 0xffff) return true; // multicast
  }

  if (firstHextet === 0x2001 && secondHextet === 0x0db8) return true; // documentation
  if (firstHextet === 0x2001 && secondHextet === 0x0002) return true; // benchmarking

  if (mappedIpv4FromIpv6(host)) return true;

  return false;
}

function blockedHostReason(host: string): string | null {
  if (!host) return "missing hostname";
  if (BLOCKED_HOSTNAMES.has(host)) return "local hostnames are not allowed";
  if (host.endsWith(".localhost")) return "localhost subdomains are not allowed";
  if (host.endsWith(".local") || host.endsWith(".internal")) {
    return "internal hostnames are not allowed";
  }
  if (isBlockedIpv4(host)) return "private/special-use IPv4 ranges are not allowed";
  if (isBlockedIpv6(host)) return "local/private IPv6 ranges are not allowed";
  return null;
}

function ipLiteralFamily(host: string): 0 | 4 | 6 {
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return 4;
  if (host.includes(":") && /^[0-9a-f:.]+$/i.test(host)) return 6;
  return 0;
}

function blockedResolvedAddressReason(address: string): string | null {
  const normalized = normalizeHostname(address);
  const family = ipLiteralFamily(normalized);
  if (family === 4 && isBlockedIpv4(normalized)) return "private/special-use IPv4 ranges are not allowed";
  if (family === 6 && isBlockedIpv6(normalized)) {
    return "local/private IPv6 ranges are not allowed";
  }
  return null;
}

export function validateOutboundNetworkUrl(
  rawUrl: string,
  options: NetworkUrlValidationOptions,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Blocked ${options.context}: invalid URL`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Blocked ${options.context}: URL scheme "${parsed.protocol}" is not allowed (http/https only)`,
    );
  }

  if (options.requireHttps && parsed.protocol !== "https:") {
    throw new Error(`Blocked ${options.context}: HTTPS is required`);
  }

  const host = normalizeHostname(parsed.hostname);
  const reason = blockedHostReason(host);
  if (reason) {
    throw new Error(`Blocked ${options.context}: host "${host}" is not allowed (${reason})`);
  }

  return parsed;
}

export async function resolveOutboundNetworkUrl(
  rawUrl: string,
  options: NetworkUrlValidationOptions,
): Promise<ResolvedOutboundNetworkUrl> {
  const url = validateOutboundNetworkUrl(rawUrl, options);
  const host = normalizeHostname(url.hostname);
  const literalFamily = ipLiteralFamily(host);
  const addresses: ResolvedNetworkAddress[] = literalFamily
    ? [{ address: host, family: literalFamily }]
    : ((await (await import("node:dns/promises")).lookup(host, {
        all: true,
        verbatim: true,
      })) as ResolvedNetworkAddress[]);

  if (addresses.length === 0) {
    throw new Error(`Blocked ${options.context}: host "${host}" did not resolve`);
  }

  for (const address of addresses) {
    const reason = blockedResolvedAddressReason(address.address);
    if (reason) {
      throw new Error(
        `Blocked ${options.context}: resolved address "${address.address}" is not allowed (${reason})`,
      );
    }
  }

  return { url, addresses };
}

function headersToRecord(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {};
  return Object.fromEntries(new Headers(headers).entries());
}

function choosePinnedAddress(
  addresses: ResolvedNetworkAddress[],
  requestedFamily?: number,
): ResolvedNetworkAddress {
  const exact = requestedFamily
    ? addresses.find((address) => address.family === requestedFamily)
    : undefined;
  return exact ?? addresses[0];
}

async function writeRequestBody(
  req: { write: (chunk: Uint8Array) => boolean; end: () => void; destroy: (err?: Error) => void },
  body: ReadableStream<Uint8Array> | null,
): Promise<void> {
  if (!body) {
    req.end();
    return;
  }

  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) req.write(value);
    }
    req.end();
  } catch (err) {
    req.destroy(err instanceof Error ? err : new Error(String(err)));
  } finally {
    reader.releaseLock();
  }
}

function requestInitWithDuplex(init: RequestInit): RequestInit {
  if (init.body instanceof ReadableStream) {
    return { ...init, duplex: "half" } as RequestInit;
  }
  return init;
}

function withDefaultTimeout(init: RequestInit): RequestInit {
  if (init.signal || typeof AbortSignal === "undefined" || !("timeout" in AbortSignal)) return init;
  return { ...init, signal: AbortSignal.timeout(DEFAULT_PLUGIN_NETWORK_TIMEOUT_MS) };
}

export async function fetchResolvedOutboundUrl(
  resolved: ResolvedOutboundNetworkUrl,
  init: RequestInit = {},
): Promise<Response> {
  const url = resolved.url;
  const normalizedInit = withDefaultTimeout(init);
  const normalizedRequest =
    normalizedInit.body == null ? null : new Request(url, requestInitWithDuplex(normalizedInit));
  const { request } =
    url.protocol === "https:" ? await import("node:https") : await import("node:http");
  const { Readable } = await import("node:stream");
  const method = normalizedRequest?.method ?? normalizedInit.method ?? "GET";
  const headers = headersToRecord(normalizedRequest?.headers ?? normalizedInit.headers);

  return new Promise<Response>((resolve, reject) => {
    const req = request(
      url,
      {
        method,
        headers,
        lookup: (_hostname, options, callback) => {
          const requestedFamily = typeof options.family === "number" ? options.family : undefined;
          const pinned = choosePinnedAddress(resolved.addresses, requestedFamily);
          callback(null, pinned.address, pinned.family);
        },
      },
      (res) => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) {
            for (const entry of value) responseHeaders.append(name, entry);
          } else if (value !== undefined) {
            responseHeaders.set(name, String(value));
          }
        }

        resolve(
          new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, {
            status: res.statusCode ?? 0,
            statusText: res.statusMessage,
            headers: responseHeaders,
          }),
        );
      },
    );

    req.on("error", reject);
    normalizedInit.signal?.addEventListener("abort", () => {
      req.destroy(new Error("Request aborted"));
    });

    writeRequestBody(req, normalizedRequest?.body ?? null).catch(reject);
  });
}

export async function fetchOutboundNetworkUrl(
  rawUrl: string,
  options: NetworkUrlValidationOptions,
  init: RequestInit = {},
): Promise<Response> {
  const resolved = await resolveOutboundNetworkUrl(rawUrl, options);
  return fetchResolvedOutboundUrl(resolved, { ...init, redirect: "manual" });
}
