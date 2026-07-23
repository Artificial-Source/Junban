export const DESKTOP_RUNTIME_PROTOCOL_VERSION = 1 as const;

export interface DesktopRuntimeConfig {
  protocol: typeof DESKTOP_RUNTIME_PROTOCOL_VERSION;
  buildVersion: string;
  port: number;
  apiBase: string;
  apiToken: string;
  logLocation: string;
}

export interface DesktopRuntimeStartupError {
  code: string;
  message: string;
  logLocation: string;
}

let installedRuntime: DesktopRuntimeConfig | null = null;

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

export function isPackagedDesktopMainRenderer(): boolean {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return false;
  return !getClientBoolean(import.meta.env?.VITE_TAURI_DEV, "VITE_TAURI_DEV");
}

export function validateDesktopRuntimeConfig(
  value: unknown,
  expectedBuildVersion: string,
): DesktopRuntimeConfig {
  if (!isPlainObject(value)) throw new Error("DESKTOP_RUNTIME_RESPONSE_INVALID");
  const keys = Object.keys(value).sort();
  const expectedKeys = [
    "apiBase",
    "apiToken",
    "buildVersion",
    "logLocation",
    "port",
    "protocol",
  ].sort();
  if (
    keys.length !== expectedKeys.length ||
    keys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw new Error("DESKTOP_RUNTIME_RESPONSE_INVALID");
  }
  if (
    value.protocol !== DESKTOP_RUNTIME_PROTOCOL_VERSION ||
    value.buildVersion !== expectedBuildVersion ||
    typeof value.port !== "number" ||
    !Number.isInteger(value.port) ||
    value.port < 1 ||
    value.port > 65_535 ||
    typeof value.apiBase !== "string" ||
    value.apiBase !== `http://127.0.0.1:${value.port}/api` ||
    typeof value.apiToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.apiToken) ||
    value.logLocation !== "AppData/desktop-runtime/logs/sidecar.log"
  ) {
    throw new Error("DESKTOP_RUNTIME_RESPONSE_INCOMPATIBLE");
  }
  return Object.freeze(value as unknown as DesktopRuntimeConfig);
}

function sameRuntimeConfig(left: DesktopRuntimeConfig, right: DesktopRuntimeConfig): boolean {
  return (
    left.protocol === right.protocol &&
    left.buildVersion === right.buildVersion &&
    left.port === right.port &&
    left.apiBase === right.apiBase &&
    left.apiToken === right.apiToken &&
    left.logLocation === right.logLocation
  );
}

export function installDesktopRuntimeConfig(
  config: DesktopRuntimeConfig,
  allowExplicitReplacement = false,
): void {
  if (installedRuntime) {
    if (!sameRuntimeConfig(installedRuntime, config)) {
      if (!allowExplicitReplacement) {
        throw new Error("DESKTOP_RUNTIME_ALREADY_INSTALLED");
      }
      installedRuntime = config;
    }
    return;
  }
  installedRuntime = config;
}

export function getDesktopRuntimeConfig(): DesktopRuntimeConfig | null {
  return installedRuntime;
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
        error.logLocation === "AppData/desktop-runtime/logs/sidecar.log"
          ? error.logLocation
          : "AppData/desktop-runtime/logs/sidecar.log",
    };
  }
  if (error instanceof Error && /^[A-Z0-9_]{3,96}$/.test(error.message)) {
    return {
      code: error.message,
      message: "Junban could not safely start its desktop server.",
      logLocation: "AppData/desktop-runtime/logs/sidecar.log",
    };
  }
  return {
    code: "DESKTOP_RUNTIME_STARTUP_FAILED",
    message: "Junban could not safely start its desktop server.",
    logLocation: "AppData/desktop-runtime/logs/sidecar.log",
  };
}

async function invokeRuntime(command: string, args?: Record<string, unknown>): Promise<unknown> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke(command, args);
}

export async function loadPackagedDesktopRuntimeConfig(): Promise<DesktopRuntimeConfig> {
  const value = await invokeRuntime("desktop_runtime_config");
  const config = validateDesktopRuntimeConfig(value, __JUNBAN_APP_VERSION__);
  installDesktopRuntimeConfig(config);
  return config;
}

export async function retryPackagedDesktopRuntimeConfig(): Promise<DesktopRuntimeConfig> {
  const value = await invokeRuntime("desktop_runtime_retry");
  const config = validateDesktopRuntimeConfig(value, __JUNBAN_APP_VERSION__);
  installDesktopRuntimeConfig(config);
  return config;
}

export async function setPackagedDesktopRuntimePort(port: number): Promise<DesktopRuntimeConfig> {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("DESKTOP_RUNTIME_PORT_INVALID");
  }
  const value = await invokeRuntime("desktop_runtime_set_port", { port });
  const config = validateDesktopRuntimeConfig(value, __JUNBAN_APP_VERSION__);
  installDesktopRuntimeConfig(config, true);
  return config;
}

export async function restorePackagedDesktopPreCutoverBackup(): Promise<DesktopRuntimeConfig> {
  const value = await invokeRuntime("desktop_restore_pre_cutover_backup", {
    acceptPostCutoverDataLoss: true,
  });
  const config = validateDesktopRuntimeConfig(value, __JUNBAN_APP_VERSION__);
  installDesktopRuntimeConfig(config, true);
  return config;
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
}
