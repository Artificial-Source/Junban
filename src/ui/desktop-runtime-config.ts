export const DESKTOP_RUNTIME_PROTOCOL_VERSION = 2 as const;
export const DESKTOP_RUNTIME_DATABASE_LOCATION = "AppData/ASF Junban/server/junban.db" as const;
const DESKTOP_RUNTIME_LOG_LOCATION = "AppData/desktop-runtime/logs/sidecar.log" as const;
const MAX_HOSTNAMES = 8;

export interface DesktopRuntimeConnectionConfig {
  protocol: typeof DESKTOP_RUNTIME_PROTOCOL_VERSION;
  buildVersion: string;
  port: number;
  apiBase: string;
  apiToken: string;
  logLocation: typeof DESKTOP_RUNTIME_LOG_LOCATION;
}

export interface DesktopRuntimeConfig extends DesktopRuntimeConnectionConfig {
  hostedAccess: boolean;
  hostnames: string[];
  configGeneration: number;
  databaseLocation: typeof DESKTOP_RUNTIME_DATABASE_LOCATION;
  tailscaleServeCommand: string;
  servedUrls: string[];
}

export interface DesktopRuntimeStartupError {
  code: string;
  message: string;
  logLocation: string;
}

let installedRuntime: DesktopRuntimeConnectionConfig | null = null;
let installedAuthority: DesktopRuntimeConfig | null = null;

function getClientBoolean(value: string | undefined, name: string): boolean {
  if (value === undefined) return false;
  const normalized = value.trim().toLowerCase();
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`${name} must be either "true" or "false".`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expectedKeys: string[]): boolean {
  const keys = Object.keys(value).sort();
  const expected = [...expectedKeys].sort();
  return keys.length === expected.length && keys.every((key, index) => key === expected[index]);
}

function isValidPort(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65_535;
}

function isNormalizedHostname(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 253) return false;
  if (value !== value.toLowerCase() || !/^[a-z0-9.-]+$/.test(value)) return false;
  if (
    value.startsWith(".") ||
    value.endsWith(".") ||
    value === "localhost" ||
    value.endsWith(".localhost")
  )
    return false;
  const labels = value.split(".");
  if (
    labels.length === 4 &&
    labels.every((label) => /^\d{1,3}$/.test(label) && Number(label) <= 255)
  )
    return false;
  return labels.every(
    (label) =>
      label.length >= 1 &&
      label.length <= 63 &&
      !label.startsWith("xn--") &&
      /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label),
  );
}

export function isPackagedDesktopRenderer(): boolean {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return false;
  return !getClientBoolean(import.meta.env?.VITE_TAURI_DEV, "VITE_TAURI_DEV");
}

export function validateDesktopRuntimeConnectionConfig(
  value: unknown,
  expectedBuildVersion: string,
): DesktopRuntimeConnectionConfig {
  if (!isPlainObject(value)) throw new Error("DESKTOP_RUNTIME_RESPONSE_INVALID");
  if (
    !hasExactKeys(value, ["apiBase", "apiToken", "buildVersion", "logLocation", "port", "protocol"])
  ) {
    throw new Error("DESKTOP_RUNTIME_RESPONSE_INVALID");
  }
  if (
    value.protocol !== DESKTOP_RUNTIME_PROTOCOL_VERSION ||
    value.buildVersion !== expectedBuildVersion ||
    !isValidPort(value.port) ||
    value.apiBase !== `http://127.0.0.1:${value.port}/api` ||
    typeof value.apiToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.apiToken) ||
    value.logLocation !== DESKTOP_RUNTIME_LOG_LOCATION
  ) {
    throw new Error("DESKTOP_RUNTIME_RESPONSE_INCOMPATIBLE");
  }
  return Object.freeze(value as unknown as DesktopRuntimeConnectionConfig);
}

export function validateDesktopRuntimeConfig(
  value: unknown,
  expectedBuildVersion: string,
): DesktopRuntimeConfig {
  if (!isPlainObject(value)) throw new Error("DESKTOP_RUNTIME_RESPONSE_INVALID");
  if (
    !hasExactKeys(value, [
      "apiBase",
      "apiToken",
      "buildVersion",
      "configGeneration",
      "databaseLocation",
      "hostedAccess",
      "hostnames",
      "logLocation",
      "port",
      "protocol",
      "servedUrls",
      "tailscaleServeCommand",
    ])
  ) {
    throw new Error("DESKTOP_RUNTIME_RESPONSE_INVALID");
  }

  const connection = validateDesktopRuntimeConnectionConfig(
    {
      protocol: value.protocol,
      buildVersion: value.buildVersion,
      port: value.port,
      apiBase: value.apiBase,
      apiToken: value.apiToken,
      logLocation: value.logLocation,
    },
    expectedBuildVersion,
  );
  const hostnames = value.hostnames;
  const hostnameListValid =
    Array.isArray(hostnames) &&
    hostnames.length <= MAX_HOSTNAMES &&
    hostnames.every(isNormalizedHostname) &&
    new Set(hostnames).size === hostnames.length &&
    hostnames.every((hostname, index) => index === 0 || hostnames[index - 1] < hostname);
  const expectedServedUrls = hostnameListValid
    ? hostnames.map((hostname) => `https://${hostname}`)
    : [];
  if (
    typeof value.hostedAccess !== "boolean" ||
    !hostnameListValid ||
    (value.hostedAccess && hostnames.length === 0) ||
    typeof value.configGeneration !== "number" ||
    !Number.isInteger(value.configGeneration) ||
    value.configGeneration < 1 ||
    value.configGeneration > 0xffff_ffff ||
    value.databaseLocation !== DESKTOP_RUNTIME_DATABASE_LOCATION ||
    value.tailscaleServeCommand !== `tailscale serve --bg http://127.0.0.1:${connection.port}` ||
    !Array.isArray(value.servedUrls) ||
    value.servedUrls.length !== expectedServedUrls.length ||
    !value.servedUrls.every((url, index) => url === expectedServedUrls[index])
  ) {
    throw new Error("DESKTOP_RUNTIME_RESPONSE_INCOMPATIBLE");
  }

  const config = value as unknown as DesktopRuntimeConfig;
  Object.freeze(config.hostnames);
  Object.freeze(config.servedUrls);
  return Object.freeze(config);
}

function sameRuntimeConfig(
  left: DesktopRuntimeConnectionConfig,
  right: DesktopRuntimeConnectionConfig,
): boolean {
  return (
    left.protocol === right.protocol &&
    left.buildVersion === right.buildVersion &&
    left.port === right.port &&
    left.apiBase === right.apiBase &&
    left.apiToken === right.apiToken &&
    left.logLocation === right.logLocation
  );
}

function sameAuthorityConfig(left: DesktopRuntimeConfig, right: DesktopRuntimeConfig): boolean {
  return (
    sameRuntimeConfig(left, right) &&
    left.hostedAccess === right.hostedAccess &&
    left.configGeneration === right.configGeneration &&
    left.databaseLocation === right.databaseLocation &&
    left.tailscaleServeCommand === right.tailscaleServeCommand &&
    left.hostnames.join("\n") === right.hostnames.join("\n") &&
    left.servedUrls.join("\n") === right.servedUrls.join("\n")
  );
}

export function installDesktopRuntimeConfig(
  config: DesktopRuntimeConnectionConfig,
  allowExplicitReplacement = false,
): void {
  if (
    installedAuthority &&
    "hostedAccess" in config &&
    !sameAuthorityConfig(installedAuthority, config as DesktopRuntimeConfig) &&
    !allowExplicitReplacement
  ) {
    throw new Error("DESKTOP_RUNTIME_ALREADY_INSTALLED");
  }

  if (installedRuntime) {
    const connectionChanged = !sameRuntimeConfig(installedRuntime, config);
    if (connectionChanged && !allowExplicitReplacement) {
      throw new Error("DESKTOP_RUNTIME_ALREADY_INSTALLED");
    }
    if (connectionChanged || (allowExplicitReplacement && "hostedAccess" in config)) {
      installedRuntime = config;
    }
  } else {
    installedRuntime = config;
  }

  if ("hostedAccess" in config) {
    installedAuthority = config as DesktopRuntimeConfig;
  }
}

export function getDesktopRuntimeConfig(): DesktopRuntimeConnectionConfig | null {
  return installedRuntime;
}

/** Main-renderer-only authority. Quick Capture never receives this response shape. */
export function getDesktopRuntimeAuthorityConfig(): DesktopRuntimeConfig | null {
  return installedAuthority;
}

/** The token can be revealed by later trusted-main UI without another native round trip. */
export function getPackagedDesktopApiTokenForTrustedMain(): string | null {
  return installedAuthority?.apiToken ?? null;
}

export function normalizeDesktopRuntimeError(error: unknown): DesktopRuntimeStartupError {
  if (isPlainObject(error)) {
    const code =
      typeof error.code === "string" && /^[A-Z0-9_]{3,96}$/.test(error.code)
        ? error.code
        : "DESKTOP_RUNTIME_STARTUP_FAILED";
    return {
      code,
      message:
        typeof error.message === "string" && error.message.length <= 300
          ? error.message
          : "Junban could not safely start its desktop server.",
      logLocation:
        error.logLocation === DESKTOP_RUNTIME_LOG_LOCATION
          ? error.logLocation
          : DESKTOP_RUNTIME_LOG_LOCATION,
    };
  }
  if (error instanceof Error && /^[A-Z0-9_]{3,96}$/.test(error.message)) {
    return {
      code: error.message,
      message: "Junban could not safely start its desktop server.",
      logLocation: DESKTOP_RUNTIME_LOG_LOCATION,
    };
  }
  return {
    code: "DESKTOP_RUNTIME_STARTUP_FAILED",
    message: "Junban could not safely start its desktop server.",
    logLocation: DESKTOP_RUNTIME_LOG_LOCATION,
  };
}

async function invokeRuntime(command: string, args?: Record<string, unknown>): Promise<unknown> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke(command, args);
}

function installAuthority(value: unknown, allowExplicitReplacement: boolean): DesktopRuntimeConfig {
  const config = validateDesktopRuntimeConfig(value, __JUNBAN_APP_VERSION__);
  installDesktopRuntimeConfig(config, allowExplicitReplacement);
  return config;
}

export async function loadPackagedDesktopRuntimeConfig(): Promise<DesktopRuntimeConfig> {
  return installAuthority(await invokeRuntime("desktop_runtime_config"), false);
}

export async function loadPackagedQuickCaptureRuntimeConfig(): Promise<DesktopRuntimeConnectionConfig> {
  const value = await invokeRuntime("desktop_runtime_connection_config");
  const config = validateDesktopRuntimeConnectionConfig(value, __JUNBAN_APP_VERSION__);
  installDesktopRuntimeConfig(config);
  return config;
}

export async function retryPackagedDesktopRuntimeConfig(): Promise<DesktopRuntimeConfig> {
  // Retry is also recovery after a native config/token write whose sidecar restart failed.
  return installAuthority(await invokeRuntime("desktop_runtime_retry"), true);
}

export async function setPackagedDesktopRuntimePort(port: number): Promise<DesktopRuntimeConfig> {
  if (!isValidPort(port)) throw new Error("DESKTOP_RUNTIME_PORT_INVALID");
  return installAuthority(await invokeRuntime("desktop_runtime_set_port", { port }), true);
}

export async function setPackagedDesktopHostedAccess(
  hostedAccess: boolean,
  hostnames: string[],
): Promise<DesktopRuntimeConfig> {
  if (typeof hostedAccess !== "boolean" || !Array.isArray(hostnames)) {
    throw new Error("DESKTOP_RUNTIME_HOSTNAMES_INVALID");
  }
  return installAuthority(
    await invokeRuntime("desktop_runtime_set_hosted_access", { hostedAccess, hostnames }),
    true,
  );
}

export async function rotatePackagedDesktopApiToken(): Promise<DesktopRuntimeConfig> {
  return installAuthority(await invokeRuntime("desktop_runtime_rotate_token"), true);
}

export async function getPackagedDesktopAutostartEnabled(): Promise<boolean> {
  const { isEnabled } = await import("@tauri-apps/plugin-autostart");
  return isEnabled();
}

/**
 * Mutation only — enables or disables OS-login autostart without a verification read.
 * The caller reconciles actual OS state via {@link getPackagedDesktopAutostartEnabled}
 * after every mutation outcome so a verification failure surfaces as unknown
 * rather than a stale or assumed value.
 */
export async function mutatePackagedDesktopAutostartEnabled(enabled: boolean): Promise<void> {
  const { disable, enable } = await import("@tauri-apps/plugin-autostart");
  if (enabled) await enable();
  else await disable();
}

export async function restorePackagedDesktopPreCutoverBackup(): Promise<DesktopRuntimeConfig> {
  return installAuthority(
    await invokeRuntime("desktop_restore_pre_cutover_backup", {
      acceptPostCutoverDataLoss: true,
    }),
    true,
  );
}

export async function listenForPackagedDesktopRuntimeFailure(
  listener: (error: DesktopRuntimeStartupError) => void,
): Promise<() => void> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<unknown>("junban://desktop-runtime-failed", (event) => {
    listener(normalizeDesktopRuntimeError(event.payload));
  });
}

export async function requestPackagedDesktopRestartAfterRestore(): Promise<void> {
  if (!installedRuntime) return;
  await invokeRuntime("desktop_runtime_request_restart");
}

export function resetDesktopRuntimeConfigForTests(): void {
  if (!import.meta.env?.DEV) throw new Error("Desktop runtime reset is test-only");
  installedRuntime = null;
  installedAuthority = null;
}
