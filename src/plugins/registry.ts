import fs from "node:fs";
import { z } from "zod";
import { Sha256Digest } from "./package-integrity.js";
import { fetchOutboundNetworkUrl, validateOutboundNetworkUrl } from "./network-policy.js";

const RegistryEntry = z
  .object({
    id: z.string(),
    name: z.string(),
    description: z.string(),
    author: z.string(),
    version: z.string(),
    repository: z.string(),
    downloadUrl: z.string().url().optional(),
    sha256: Sha256Digest.optional(),
    tags: z.array(z.string()),
    minJunbanVersion: z.string(),
    icon: z.string().optional(),
    downloads: z.number().optional(),
    longDescription: z.string().optional(),
  })
  .superRefine((entry, ctx) => {
    if (entry.downloadUrl && !entry.sha256) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sha256"],
        message: "Installable registry entries require a SHA-256 digest",
      });
    }
    if (entry.sha256 && !entry.downloadUrl) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["downloadUrl"],
        message: "Registry SHA-256 digest requires a download URL",
      });
    }
  });

const _RegistrySchema = z.object({
  version: z.literal(2),
  description: z.string().optional(),
  lastUpdated: z.string().optional(),
  plugins: z.array(RegistryEntry),
});

export type RegistryEntry = z.infer<typeof RegistryEntry>;
export type Registry = z.infer<typeof _RegistrySchema>;
export type PluginRegistryErrorKind = "read" | "invalid" | "network" | "response" | "size";

export const PLUGIN_REGISTRY_ERROR_CODE = "PLUGIN_REGISTRY_UNAVAILABLE" as const;
export const PLUGIN_REGISTRY_ERROR_STATUS = 503 as const;

const REGISTRY_ERROR_MESSAGES: Record<PluginRegistryErrorKind, string> = {
  read: "Plugin registry could not be read",
  invalid: "Plugin registry is invalid; schema version 2 is required",
  network: "Plugin registry request failed",
  response: "Plugin registry server returned an unsuccessful response",
  size: "Plugin registry response exceeds the allowed size",
};

/** Public, credential-safe registry failure used by API transports and the UI. */
export class PluginRegistryError extends Error {
  readonly code = PLUGIN_REGISTRY_ERROR_CODE;

  constructor(
    readonly kind: PluginRegistryErrorKind,
    options?: ErrorOptions,
  ) {
    super(REGISTRY_ERROR_MESSAGES[kind], options);
    this.name = "PluginRegistryError";
  }
}

export interface PluginRegistryErrorResponse {
  error: string;
  code: typeof PLUGIN_REGISTRY_ERROR_CODE;
}

export function toPluginRegistryErrorResponse(error: unknown): PluginRegistryErrorResponse {
  const message =
    error instanceof PluginRegistryError
      ? error.message
      : "Plugin registry is temporarily unavailable";
  return { error: message, code: PLUGIN_REGISTRY_ERROR_CODE };
}

function parseRegistry(value: unknown): RegistryEntry[] {
  const parsed = _RegistrySchema.safeParse(value);
  if (!parsed.success) throw new PluginRegistryError("invalid", { cause: parsed.error });
  return parsed.data.plugins;
}

/** TTL for the in-memory remote registry cache (5 minutes). */
export const REGISTRY_CACHE_TTL_MS = 5 * 60 * 1000;
/** Remote registries are metadata documents, not package payloads. */
export const REGISTRY_MAX_RESPONSE_BYTES = 512 * 1024;
export const REGISTRY_REQUEST_TIMEOUT_MS = 5_000;

type RegistryFetch = typeof fetchOutboundNetworkUrl;

export interface PluginRegistryOptions {
  /** Test seam; production uses the shared DNS-pinned outbound fetch policy. */
  fetch?: RegistryFetch;
  /** Tests may lower, but never increase, the production bounds. */
  timeoutMs?: number;
  maxResponseBytes?: number;
}

interface RegistryCache {
  data: RegistryEntry[];
  fetchedAt: number;
}

async function readResponseWithLimit(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength) {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      throw new PluginRegistryError("size");
    }
  }

  if (!response.body) throw new PluginRegistryError("invalid");

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new PluginRegistryError("size");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new PluginRegistryError("invalid", { cause: error });
  }
}

/**
 * Plugin registry client — fetches and parses the community plugin directory.
 */
export class PluginRegistry {
  private remoteCache: Map<string, RegistryCache> = new Map();
  private readonly remoteFetch: RegistryFetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(
    private registryPath: string,
    options: PluginRegistryOptions = {},
  ) {
    this.remoteFetch = options.fetch ?? fetchOutboundNetworkUrl;
    this.timeoutMs = Math.min(
      options.timeoutMs ?? REGISTRY_REQUEST_TIMEOUT_MS,
      REGISTRY_REQUEST_TIMEOUT_MS,
    );
    this.maxResponseBytes = Math.min(
      options.maxResponseBytes ?? REGISTRY_MAX_RESPONSE_BYTES,
      REGISTRY_MAX_RESPONSE_BYTES,
    );
  }

  /** Load the configured local path or remote HTTPS registry source. */
  async load(): Promise<RegistryEntry[]> {
    return /^https?:\/\//i.test(this.registryPath)
      ? this.fetchRemote(this.registryPath)
      : this.loadLocal();
  }

  /** Load the registry from a local JSON file. */
  async loadLocal(): Promise<RegistryEntry[]> {
    let data: string;
    try {
      data = fs.readFileSync(this.registryPath, "utf-8");
    } catch (error) {
      throw new PluginRegistryError("read", { cause: error });
    }

    try {
      return parseRegistry(JSON.parse(data));
    } catch (error) {
      if (error instanceof PluginRegistryError) throw error;
      throw new PluginRegistryError("invalid", { cause: error });
    }
  }

  /**
   * Fetch the registry from a remote URL.
   * Results are cached in memory for {@link REGISTRY_CACHE_TTL_MS} (default 5 min).
   * Pass `forceRefresh: true` to bypass the cache.
   */
  async fetchRemote(url: string, opts?: { forceRefresh?: boolean }): Promise<RegistryEntry[]> {
    // Return cached data if still fresh
    if (!opts?.forceRefresh) {
      const cached = this.remoteCache.get(url);
      if (cached && Date.now() - cached.fetchedAt < REGISTRY_CACHE_TTL_MS) {
        return cached.data;
      }
    }

    const signal = AbortSignal.timeout(this.timeoutMs);
    let res: Response;
    try {
      validateOutboundNetworkUrl(url, { context: "plugin registry", requireHttps: true });
      res = await this.remoteFetch(
        url,
        { context: "plugin registry", requireHttps: true },
        { redirect: "manual", signal },
      );
    } catch (error) {
      throw new PluginRegistryError("network", { cause: error });
    }
    if (res.status >= 300 && res.status < 400) {
      throw new PluginRegistryError("response");
    }
    if (!res.ok) {
      throw new PluginRegistryError("response");
    }

    let text: string;
    try {
      text = await readResponseWithLimit(res, this.maxResponseBytes);
    } catch (error) {
      if (error instanceof PluginRegistryError) throw error;
      throw new PluginRegistryError("network", { cause: error });
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch (error) {
      throw new PluginRegistryError("invalid", { cause: error });
    }

    const plugins = parseRegistry(json);
    this.remoteCache.set(url, {
      data: plugins,
      fetchedAt: Date.now(),
    });
    return plugins;
  }

  /** Search plugins by keyword. */
  search(plugins: RegistryEntry[], query: string): RegistryEntry[] {
    const q = query.toLowerCase();
    return plugins.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q) ||
        p.tags.some((t) => t.includes(q)),
    );
  }
}
