import { isTauri } from "../../utils/tauri.js";
import { sanitizeUrlForLogging } from "../../utils/url-sanitizer.js";
import { recordError } from "../errors/error-log.js";

export { isTauri };

const REMOTE_API_URL_KEY = "junban.remoteApiUrl";
const REMOTE_API_TOKEN_KEY = "junban.remoteApiToken";
const LOCAL_API_SESSION_PATH = "session-token";

export interface RemoteApiConfig {
  url: string;
  token: string;
}

/** Packaged Tauri intentionally remains local-only; Remote Server is source/browser-only. */
export function supportsRemoteApiConfiguration(): boolean {
  return !isTauri();
}

function getLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeApiBase(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) return "";

  try {
    const url = new URL(trimmed);
    const pathname = url.pathname.replace(/\/+$/, "");
    url.pathname = !pathname || pathname === "/" ? "/api" : pathname;
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/+$/, "");
  } catch {
    return trimmed;
  }
}

export function getRemoteApiConfig(): RemoteApiConfig {
  if (!supportsRemoteApiConfiguration()) return { url: "", token: "" };

  const storage = getLocalStorage();
  return {
    url: storage?.getItem(REMOTE_API_URL_KEY) ?? "",
    token: storage?.getItem(REMOTE_API_TOKEN_KEY) ?? "",
  };
}

export function setRemoteApiConfig(config: RemoteApiConfig): void {
  if (!supportsRemoteApiConfiguration()) return;

  const storage = getLocalStorage();
  if (!storage) return;

  const normalizedUrl = normalizeApiBase(config.url);
  if (normalizedUrl) {
    storage.setItem(REMOTE_API_URL_KEY, normalizedUrl);
  } else {
    storage.removeItem(REMOTE_API_URL_KEY);
  }

  if (config.token.trim()) {
    storage.setItem(REMOTE_API_TOKEN_KEY, config.token.trim());
  } else {
    storage.removeItem(REMOTE_API_TOKEN_KEY);
  }
}

function getConfiguredApiBase(): string | null {
  if (!supportsRemoteApiConfiguration()) return null;

  const remoteUrl = getRemoteApiConfig().url;
  if (remoteUrl) return remoteUrl;
  if (import.meta.env?.VITE_API_URL) return normalizeApiBase(import.meta.env.VITE_API_URL);
  return null;
}

function getApiToken(): string | null {
  if (!supportsRemoteApiConfiguration()) return null;

  const remoteToken = getRemoteApiConfig().token;
  if (remoteToken) return remoteToken;
  return import.meta.env?.VITE_API_TOKEN || null;
}

let runtimeApiSessionPromise: Promise<boolean> | null = null;

async function ensureRuntimeApiSession(forceRefresh = false): Promise<boolean> {
  if (forceRefresh) runtimeApiSessionPromise = null;
  runtimeApiSessionPromise ??= (async () => {
    const res = await fetch(buildApiUrl(LOCAL_API_SESSION_PATH), { credentials: "include" });
    return res.ok;
  })();

  return runtimeApiSessionPromise;
}

function withBearerToken(init: RequestInit | undefined, token: string): RequestInit {
  const headers = new Headers(init?.headers);
  if (!headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  return { ...init, headers };
}

/**
 * Whether the frontend should use direct in-process service calls (WASM SQLite).
 * Returns true in packaged Tauri mode when no backend server is configured.
 *
 * When `VITE_USE_BACKEND=true` (set automatically by `pnpm dev:full` and Tauri
 * dev mode), or when `VITE_API_URL` is set, API calls go through fetch to the
 * backend server instead.
 */
export function useDirectServices(): boolean {
  // Packaged builds are intentionally local-only and never honor arbitrary
  // renderer-configured network endpoints.
  if (isTauri()) return true;
  // If explicitly told to use the backend server, never use direct services
  if (getConfiguredApiBase()) return false;
  if (import.meta.env?.VITE_USE_BACKEND === "true") return false;
  // In plain browser dev (pnpm dev), use Vite's inline apiPlugin (fetch to /api)
  return false;
}

/**
 * Base URL for API requests.
 *
 * - In packaged Tauri: `/api` (unused because calls use direct services)
 * - In browser with `VITE_API_URL`: that URL
 * - Otherwise: `/api` (relative, handled by Vite proxy or inline apiPlugin)
 */
export const BASE: string = (() => {
  if (isTauri()) return "/api";
  const configuredBase = getConfiguredApiBase();
  if (configuredBase) return configuredBase;
  return "/api";
})();

export function buildApiUrl(path: string, params?: Record<string, string | undefined>): string {
  const base = BASE.endsWith("/") ? BASE.slice(0, -1) : BASE;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const url = `${base}${normalizedPath}`;

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value !== undefined) search.set(key, value);
  }

  const query = search.toString();
  return query ? `${url}?${query}` : url;
}

export class ApiError extends Error {
  readonly status: number;
  readonly details: unknown;
  readonly headers: Headers;
  readonly code?: string;

  constructor(message: string, status: number, details: unknown, headers: Headers, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
    this.headers = headers;
    this.code = code;
  }
}

function getUrlString(input: RequestInfo | URL): string {
  if (input instanceof Request) return input.url;
  if (input instanceof URL) return input.toString();
  return input;
}

function getCurrentOrigin(): string {
  if (typeof window !== "undefined") return window.location.origin;
  return "http://localhost";
}

function shouldAttachApiToken(input: RequestInfo | URL): boolean {
  try {
    const origin = getCurrentOrigin();
    const requestUrl = new URL(getUrlString(input), origin);
    const baseUrl = new URL(BASE, origin);
    const basePath = baseUrl.pathname.replace(/\/+$/, "");

    if (requestUrl.origin !== baseUrl.origin) return false;
    return requestUrl.pathname === basePath || requestUrl.pathname.startsWith(`${basePath}/`);
  } catch {
    return false;
  }
}

function needsExplicitCookieCredentials(input: RequestInfo | URL): boolean {
  try {
    const origin = getCurrentOrigin();
    const requestUrl = new URL(getUrlString(input), origin);
    return requestUrl.origin !== origin;
  } catch {
    return false;
  }
}

export async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const error = await createApiError(res);
    recordError("api.response", error, {
      status: res.status,
      url: sanitizeUrlForLogging(res.url),
    });
    throw error;
  }
  return res.json() as Promise<T>;
}

export async function handleVoidResponse(res: Response): Promise<void> {
  if (!res.ok) {
    const error = await createApiError(res);
    recordError("api.response", error, {
      status: res.status,
      url: sanitizeUrlForLogging(res.url),
    });
    throw error;
  }
}

async function createApiError(res: Response): Promise<ApiError> {
  let message = `HTTP ${res.status}`;
  let details: unknown;
  let code: string | undefined;
  try {
    const body = (await res.json()) as { error?: unknown; details?: unknown; code?: unknown };
    if (typeof body.error === "string" && body.error) message = body.error;
    details = body.details;
    if (typeof body.code === "string" && body.code) code = body.code;
  } catch {
    // Use the status code message when the response body is not JSON.
  }
  return new ApiError(message, res.status, details, new Headers(res.headers), code);
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    if (!shouldAttachApiToken(input)) {
      return await (init ? fetch(input, init) : fetch(input));
    }

    const configuredToken = getApiToken();
    if (configuredToken) {
      return await fetch(input, withBearerToken(init, configuredToken));
    }

    const cookieInit = needsExplicitCookieCredentials(input)
      ? ({
          ...init,
          credentials: init?.credentials ?? "include",
        } satisfies RequestInit)
      : init;
    const firstResponse = await (cookieInit ? fetch(input, cookieInit) : fetch(input));
    if (firstResponse.status !== 401) return firstResponse;

    const sessionReady = await ensureRuntimeApiSession(true);
    if (!sessionReady) return firstResponse;

    return await (cookieInit ? fetch(input, cookieInit) : fetch(input));
  } catch (err) {
    recordError("api.fetch", err, { url: sanitizeUrlForLogging(getUrlString(input)) });
    throw err;
  }
}

export async function testRemoteApiConnection(url: string, token: string): Promise<void> {
  if (!supportsRemoteApiConfiguration()) {
    throw new Error("Remote Server clients are not supported in packaged desktop builds");
  }

  const base = normalizeApiBase(url);
  if (!base) throw new Error("Server URL is required");

  const headers = new Headers();
  if (token.trim()) headers.set("Authorization", `Bearer ${token.trim()}`);

  const res = await fetch(`${base}/settings/storage`, { headers });
  if (!res.ok) {
    if (res.status === 401) throw new Error("Unauthorized. Check the access token.");
    throw new Error(`Server returned HTTP ${res.status}`);
  }
}
