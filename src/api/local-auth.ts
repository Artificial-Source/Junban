import { randomBytes, timingSafeEqual } from "node:crypto";

export const LOCAL_API_SESSION_PATH = "/api/session-token";
export const LOCAL_API_SESSION_COOKIE = "junban_api_session";
const LOCAL_API_SESSION_COOKIE_MAX_AGE_SECONDS = 24 * 60 * 60;

export function createRuntimeApiToken(configuredToken: string | undefined): string;
export function createRuntimeApiToken(
  configuredToken: string | undefined,
  runtimeSessionEnabled: boolean,
): string | undefined;
export function createRuntimeApiToken(
  configuredToken: string | undefined,
  runtimeSessionEnabled = true,
): string | undefined {
  if (configuredToken) return configuredToken;
  return runtimeSessionEnabled ? randomBytes(32).toString("base64url") : undefined;
}

export function getBearerToken(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const [scheme, token] = header.split(" ", 2);
  return scheme?.toLowerCase() === "bearer" && token ? token : undefined;
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function safeEqual(left: string | undefined, right: string): boolean {
  if (!left) return false;
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  if (leftBuffer.length !== rightBuffer.length) return false;
  return timingSafeEqual(leftBuffer, rightBuffer);
}

export function getLocalApiSessionCookie(
  cookieHeader: string | string[] | undefined,
): string | undefined {
  const cookie = firstHeader(cookieHeader);
  if (!cookie) return undefined;

  for (const part of cookie.split(";")) {
    const [rawName, ...rawValueParts] = part.trim().split("=");
    if (rawName !== LOCAL_API_SESSION_COOKIE) continue;
    const rawValue = rawValueParts.join("=");
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return rawValue;
    }
  }

  return undefined;
}

export function createLocalApiSessionCookie(token: string): string {
  return [
    `${LOCAL_API_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/api",
    `Max-Age=${LOCAL_API_SESSION_COOKIE_MAX_AGE_SECONDS}`,
  ].join("; ");
}

export function hasValidApiToken(
  headers: {
    authorization?: string | string[];
    "x-junban-token"?: string | string[];
    cookie?: string | string[];
  },
  expectedToken: string | undefined,
): boolean {
  if (!expectedToken) return false;

  const authorization = firstHeader(headers.authorization);
  const junbanToken = firstHeader(headers["x-junban-token"]);
  const bearerToken = getBearerToken(authorization);
  const cookieToken = getLocalApiSessionCookie(headers.cookie);
  return (
    safeEqual(bearerToken, expectedToken) ||
    safeEqual(junbanToken, expectedToken) ||
    safeEqual(cookieToken, expectedToken)
  );
}

export function getPublicAuthMode(
  configuredToken: string | undefined,
  runtimeSessionEnabled = true,
): "configured" | "runtime" | "unavailable" {
  if (configuredToken) return "configured";
  return runtimeSessionEnabled ? "runtime" : "unavailable";
}
