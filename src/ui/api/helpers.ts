import { isTauri } from "../../utils/tauri.js";
import { getDesktopRuntimeConfig } from "../desktop-runtime-config.js";
import { sanitizeUrlForLogging } from "../../utils/url-sanitizer.js";
import { recordError } from "../errors/error-log.js";

export { isTauri };

const REMOTE_API_URL_KEY = "junban.remoteApiUrl";
const REMOTE_API_TOKEN_KEY = "junban.remoteApiToken";

export interface RemoteApiConfig {
  url: string;
  token: string;
}

export interface EffectiveRemoteApiConfig extends RemoteApiConfig {
  urlSource: "environment" | "stored" | "local";
}

function getClientBoolean(value: string | undefined, name: string): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`${name} must be either "true" or "false".`);
}

function isPackagedTauriRuntime(): boolean {
  return isTauri() && !getClientBoolean(import.meta.env?.VITE_TAURI_DEV, "VITE_TAURI_DEV");
}

/** Arbitrary Remote Server endpoints are browser/source-run configuration only. */
export function supportsRemoteApiConfiguration(): boolean {
  return !isTauri();
}

/** Tauri dev may store a token for its fixed local backend, but never a URL. */
export function supportsLocalDevApiCredentials(): boolean {
  return isTauri() && !isPackagedTauriRuntime();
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
  if (!supportsRemoteApiConfiguration() && !supportsLocalDevApiCredentials()) {
    return { url: "", token: "" };
  }

  const storage = getLocalStorage();
  if (supportsLocalDevApiCredentials()) {
    return { url: "", token: storage?.getItem(REMOTE_API_TOKEN_KEY) ?? "" };
  }
  return {
    url: storage?.getItem(REMOTE_API_URL_KEY) ?? "",
    token: storage?.getItem(REMOTE_API_TOKEN_KEY) ?? "",
  };
}

/** The connection requests actually use, including build-time client management. */
export function getEffectiveRemoteApiConfig(): EffectiveRemoteApiConfig {
  const config = getRemoteApiConfig();
  if (!supportsRemoteApiConfiguration()) {
    return { ...config, urlSource: "local" };
  }

  const environmentUrl = normalizeApiBase(import.meta.env?.VITE_API_URL ?? "");
  if (environmentUrl) {
    return { url: environmentUrl, token: config.token, urlSource: "environment" };
  }
  if (config.url) {
    return { ...config, urlSource: "stored" };
  }
  return { ...config, urlSource: "local" };
}

export function setRemoteApiConfig(config: RemoteApiConfig): void {
  const storage = getLocalStorage();
  if (!storage) return;

  if (supportsLocalDevApiCredentials()) {
    storage.removeItem(REMOTE_API_URL_KEY);
    if (config.token.trim()) {
      storage.setItem(REMOTE_API_TOKEN_KEY, config.token.trim());
    } else {
      storage.removeItem(REMOTE_API_TOKEN_KEY);
    }
    return;
  }
  if (!supportsRemoteApiConfiguration()) return;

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
  const desktopRuntime = getDesktopRuntimeConfig();
  if (desktopRuntime) return desktopRuntime.apiBase;
  if (!supportsRemoteApiConfiguration()) return null;

  return getEffectiveRemoteApiConfig().url || null;
}

function getApiToken(): string | null {
  const desktopRuntime = getDesktopRuntimeConfig();
  if (desktopRuntime) return desktopRuntime.apiToken;
  if (!supportsRemoteApiConfiguration() && !supportsLocalDevApiCredentials()) return null;

  const remoteToken = getRemoteApiConfig().token;
  return remoteToken || null;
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
 * Production packaged Tauri uses the native-managed loopback server. Source/browser
 * and Tauri development retain fetch mode; `VITE_USE_BACKEND=true` selects the Hono
 * server instead of Vite's inline API middleware. Every Tauri runtime ignores
 * arbitrary renderer-configured endpoints.
 */
export function useDirectServices(): boolean {
  // The packaged main renderer is admitted only after this in-memory config exists.
  // A missing config is a bootstrap error, never authority to open direct storage.
  if (isPackagedTauriRuntime()) return false;
  // If explicitly told to use the backend server, never use direct services
  if (getConfiguredApiBase()) return false;
  if (getClientBoolean(import.meta.env?.VITE_USE_BACKEND, "VITE_USE_BACKEND")) return false;
  // In plain browser dev (pnpm dev), use Vite's inline apiPlugin (fetch to /api)
  return false;
}

/**
 * Base URL for API requests.
 *
 * - In packaged Tauri: the native-managed loopback sidecar URL
 * - In browser with `VITE_API_URL`: that URL
 * - Otherwise: `/api` (relative, handled by Vite proxy or inline apiPlugin)
 */
export const BASE: string = (() => {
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
  readonly committed?: boolean;
  readonly retryable?: boolean;
  readonly hasCommittedValue: boolean;
  readonly committedValue?: unknown;

  constructor(
    message: string,
    status: number,
    details: unknown,
    headers: Headers,
    code?: string,
    committed?: boolean,
    retryable?: boolean,
    ...committedValue: [] | [unknown]
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
    this.headers = headers;
    this.code = code;
    this.committed = committed;
    this.retryable = retryable;
    this.hasCommittedValue = committedValue.length === 1;
    if (this.hasCommittedValue) {
      Object.defineProperty(this, "committedValue", {
        value: committedValue[0],
        writable: false,
        configurable: false,
        enumerable: false,
      });
    }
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
  let committed: boolean | undefined;
  let retryable: boolean | undefined;
  let committedValue: [] | [unknown] = [];
  try {
    const body = (await res.json()) as {
      error?: unknown;
      details?: unknown;
      code?: unknown;
      committed?: unknown;
      retryable?: unknown;
      hasCommittedValue?: unknown;
      committedValue?: unknown;
    };
    if (
      body.hasCommittedValue === true ||
      Object.prototype.hasOwnProperty.call(body, "committedValue")
    ) {
      committedValue = [body.committedValue];
    }
    if (typeof body.error === "string" && body.error) message = body.error;
    details = body.details;
    if (typeof body.code === "string" && body.code) code = body.code;
    if (typeof body.committed === "boolean") committed = body.committed;
    if (typeof body.retryable === "boolean") retryable = body.retryable;
  } catch {
    // Use the status code message when the response body is not JSON.
  }
  return new ApiError(
    message,
    res.status,
    details,
    new Headers(res.headers),
    code,
    committed,
    retryable,
    ...committedValue,
  );
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    if (!shouldAttachApiToken(input)) {
      return await (init ? fetch(input, init) : fetch(input));
    }

    const configuredToken = getApiToken();
    const requestInit = configuredToken ? withBearerToken(init, configuredToken) : init;
    return await (requestInit ? fetch(input, requestInit) : fetch(input));
  } catch (err) {
    recordError("api.fetch", err, { url: sanitizeUrlForLogging(getUrlString(input)) });
    throw err;
  }
}

export async function testRemoteApiConnection(url: string, token: string): Promise<void> {
  if (!supportsRemoteApiConfiguration()) {
    throw new Error("Remote Server clients are not supported in desktop runtimes");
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
