import type { Env } from "./env.js";

const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", "[::]"]);
const DEFAULT_LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1"];

export function normalizeHostName(host: string): string {
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) return "";

  if (trimmed.startsWith("[")) {
    const endBracket = trimmed.indexOf("]");
    if (endBracket >= 0) return trimmed.slice(1, endBracket);
  }

  const firstColon = trimmed.indexOf(":");
  const lastColon = trimmed.lastIndexOf(":");
  if (firstColon >= 0 && firstColon === lastColon) {
    return trimmed.slice(0, firstColon);
  }

  return trimmed;
}

export function isLoopbackHost(host: string): boolean {
  const normalized = normalizeHostName(host);
  return normalized === "localhost" || normalized === "127.0.0.1" || normalized === "::1";
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = normalizeHostName(address);
  if (normalized === "localhost" || normalized === "::1") return true;
  if (normalized.startsWith("127.")) return true;
  if (normalized.startsWith("::ffff:127.")) return true;
  return false;
}

export interface LocalDevSessionRequest {
  remoteAddress: string | undefined;
  host: string | undefined;
  origin: string | undefined;
  headers: Headers;
}

function isLoopbackOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return url.protocol === "http:" && isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
}

function hasProxyForwardingHeaders(headers: Headers): boolean {
  for (const name of headers.keys()) {
    const normalized = name.toLowerCase();
    if (
      normalized === "forwarded" ||
      normalized.startsWith("x-forwarded-") ||
      normalized === "x-real-ip"
    ) {
      return true;
    }
  }
  return false;
}

/**
 * The standalone runtime-session credential is only safe on a direct local
 * development connection. Never trust proxy-supplied client identity here.
 */
export function isLocalDevSessionRequest(request: LocalDevSessionRequest): boolean {
  return (
    isLoopbackAddress(request.remoteAddress) &&
    isLoopbackHost(request.host ?? "") &&
    isLoopbackOrigin(request.origin) &&
    !hasProxyForwardingHeaders(request.headers)
  );
}

function parseCsv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function getOriginHost(origin: string): string | null {
  try {
    return normalizeHostName(new URL(origin).host);
  } catch {
    return null;
  }
}

export function getAllowedApiHosts(
  env: Pick<Env, "API_HOST" | "API_ALLOWED_HOSTS" | "API_ALLOWED_ORIGINS">,
): Set<string> {
  const hosts = new Set(DEFAULT_LOOPBACK_HOSTS);

  const apiHost = normalizeHostName(env.API_HOST);
  if (apiHost && !WILDCARD_HOSTS.has(apiHost)) hosts.add(apiHost);

  for (const host of parseCsv(env.API_ALLOWED_HOSTS)) {
    const normalized = normalizeHostName(host);
    if (normalized) hosts.add(normalized);
  }

  for (const origin of parseCsv(env.API_ALLOWED_ORIGINS)) {
    const host = getOriginHost(origin);
    if (host) hosts.add(host);
  }

  return hosts;
}

export function isAllowedHostHeader(
  hostHeader: string | undefined,
  env: Pick<Env, "API_HOST" | "API_ALLOWED_HOSTS" | "API_ALLOWED_ORIGINS">,
): boolean {
  if (!hostHeader) return false;
  const host = normalizeHostName(hostHeader);
  if (!host) return false;
  return getAllowedApiHosts(env).has(host);
}

export function validateApiExposure(
  env: Pick<
    Env,
    | "API_HOST"
    | "JUNBAN_PROFILE"
    | "API_TOKEN"
    | "API_LOCAL_DEV_SESSION"
    | "API_ALLOW_UNAUTHENTICATED_LAN"
    | "API_ALLOWED_HOSTS"
    | "API_ALLOWED_ORIGINS"
  >,
): void {
  if (env.API_LOCAL_DEV_SESSION) {
    if (env.JUNBAN_PROFILE !== "dev") {
      throw new Error("API_LOCAL_DEV_SESSION is restricted to the dev storage profile.");
    }
    if (!isLoopbackHost(env.API_HOST)) {
      throw new Error("API_LOCAL_DEV_SESSION requires a loopback API_HOST.");
    }
  }

  if (isLoopbackHost(env.API_HOST)) return;

  if (env.API_TOKEN) return;

  const overrideSuffix = env.API_ALLOW_UNAUTHENTICATED_LAN
    ? " API_ALLOW_UNAUTHENTICATED_LAN no longer disables authentication; set API_TOKEN instead."
    : "";
  throw new Error(
    `Refusing to bind the API to a non-loopback host without API_TOKEN.${overrideSuffix}`,
  );
}
