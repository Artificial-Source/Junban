import fs from "node:fs";
import { z } from "zod";
import { Sha256Digest } from "./package-integrity.js";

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
export type PluginRegistryErrorKind = "read" | "invalid" | "network" | "response";

export const PLUGIN_REGISTRY_ERROR_CODE = "PLUGIN_REGISTRY_UNAVAILABLE" as const;
export const PLUGIN_REGISTRY_ERROR_STATUS = 503 as const;

const REGISTRY_ERROR_MESSAGES: Record<PluginRegistryErrorKind, string> = {
  read: "Plugin registry could not be read",
  invalid: "Plugin registry is invalid; schema version 2 is required",
  network: "Plugin registry request failed",
  response: "Plugin registry server returned an unsuccessful response",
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

interface RegistryCache {
  data: RegistryEntry[];
  fetchedAt: number;
}

/**
 * Plugin registry client — fetches and parses the community plugin directory.
 */
export class PluginRegistry {
  private remoteCache: Map<string, RegistryCache> = new Map();

  constructor(private registryPath: string) {}

  /** Load the configured local path or HTTP(S) registry source. */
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
  async fetchRemote(
    url: string,
    opts?: { forceRefresh?: boolean },
  ): Promise<RegistryEntry[]> {
    // Return cached data if still fresh
    if (!opts?.forceRefresh) {
      const cached = this.remoteCache.get(url);
      if (cached && Date.now() - cached.fetchedAt < REGISTRY_CACHE_TTL_MS) {
        return cached.data;
      }
    }

    let res: Response;
    try {
      res = await fetch(url);
    } catch (error) {
      throw new PluginRegistryError("network", { cause: error });
    }
    if (!res.ok) {
      throw new PluginRegistryError("response");
    }

    let json: unknown;
    try {
      json = await res.json();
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
