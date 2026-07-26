export const DESKTOP_SERVER_PROTOCOL_VERSION = 2 as const;
export const DESKTOP_SERVER_PROTOCOL_MAX_LINE_BYTES = 1_024;
export const DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES = 1_024;
export const DESKTOP_SERVER_ADMIT_FRAME = '{"kind":"admit","protocol":2}\n' as const;

export const DESKTOP_SERVER_ENV = Object.freeze({
  mode: "JUNBAN_DESKTOP_SIDECAR",
  protocol: "JUNBAN_DESKTOP_SIDECAR_PROTOCOL",
  expectedBuildVersion: "JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION",
  legacyDatabaseDirectory: "JUNBAN_DESKTOP_LEGACY_DB_DIR",
  serverDatabaseDirectory: "JUNBAN_DESKTOP_SERVER_DB_DIR",
  operation: "JUNBAN_DESKTOP_SIDECAR_OPERATION",
} as const);

export const DESKTOP_RECOVERY_OPERATION = "recover-pre-cutover" as const;
export type DesktopServerOperation = "serve" | typeof DESKTOP_RECOVERY_OPERATION;

export const DESKTOP_SERVER_BUILD_COMPATIBILITY = Object.freeze({
  strategy: "exact-app-version",
  protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
} as const);

export type DesktopServerErrorCode =
  | "PROTOCOL_MISMATCH"
  | "BUILD_VERSION_MISMATCH"
  | "CONTROL_INVALID"
  | "CONTROL_TOO_LARGE"
  | "OWNER_ACTIVE"
  | "RECOVERY_FAILED"
  | "RECOVERY_ROLLED_BACK"
  | "STORAGE_AUTHORITY_FAILED"
  | "STARTUP_FAILED";

export interface DesktopServerReadyMessage {
  kind: "ready";
  protocol: typeof DESKTOP_SERVER_PROTOCOL_VERSION;
  buildVersion: string;
  port: number;
}

export interface DesktopServerErrorMessage {
  kind: "error";
  protocol: typeof DESKTOP_SERVER_PROTOCOL_VERSION;
  buildVersion: string;
  code: DesktopServerErrorCode;
}

export interface DesktopServerRecoveryCompleteMessage {
  kind: "recovery-complete";
  protocol: typeof DESKTOP_SERVER_PROTOCOL_VERSION;
  buildVersion: string;
}

export interface DesktopServerAdmitControl {
  kind: "admit";
  protocol: typeof DESKTOP_SERVER_PROTOCOL_VERSION;
}

export interface DesktopServerShutdownControl {
  kind: "shutdown";
  protocol: typeof DESKTOP_SERVER_PROTOCOL_VERSION;
}

export type DesktopServerControl = DesktopServerAdmitControl | DesktopServerShutdownControl;

export type DesktopServerMessage =
  DesktopServerReadyMessage | DesktopServerErrorMessage | DesktopServerRecoveryCompleteMessage;

export interface DesktopServerContract {
  protocol: typeof DESKTOP_SERVER_PROTOCOL_VERSION;
  buildVersion: string;
}

export class DesktopServerProtocolError extends Error {
  readonly code: DesktopServerErrorCode;

  constructor(code: DesktopServerErrorCode) {
    super(code);
    this.name = "DesktopServerProtocolError";
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function isBuildVersion(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.-]+)?$/.test(value);
}

function parseBoundedJson(line: string, maximumBytes: number): unknown {
  if (Buffer.byteLength(line, "utf8") > maximumBytes) {
    throw new DesktopServerProtocolError("CONTROL_TOO_LARGE");
  }
  try {
    return JSON.parse(line) as unknown;
  } catch {
    throw new DesktopServerProtocolError("CONTROL_INVALID");
  }
}

export function isDesktopSidecarEnvironment(source: NodeJS.ProcessEnv): boolean {
  return source[DESKTOP_SERVER_ENV.mode] !== undefined;
}

export function validateDesktopServerContract(
  source: NodeJS.ProcessEnv,
  buildVersion: string,
): DesktopServerContract | null {
  if (!isDesktopSidecarEnvironment(source)) return null;

  if (source[DESKTOP_SERVER_ENV.mode] !== "1") {
    throw new DesktopServerProtocolError("PROTOCOL_MISMATCH");
  }

  const requestedProtocol = Number(source[DESKTOP_SERVER_ENV.protocol]);
  if (requestedProtocol !== DESKTOP_SERVER_PROTOCOL_VERSION) {
    throw new DesktopServerProtocolError("PROTOCOL_MISMATCH");
  }

  const expectedBuildVersion = source[DESKTOP_SERVER_ENV.expectedBuildVersion];
  if (!isBuildVersion(buildVersion) || expectedBuildVersion !== buildVersion) {
    throw new DesktopServerProtocolError("BUILD_VERSION_MISMATCH");
  }

  return { protocol: DESKTOP_SERVER_PROTOCOL_VERSION, buildVersion };
}

export function desktopServerOperation(source: NodeJS.ProcessEnv): DesktopServerOperation {
  const operation = source[DESKTOP_SERVER_ENV.operation];
  if (operation === undefined) return "serve";
  if (operation === DESKTOP_RECOVERY_OPERATION) return operation;
  throw new DesktopServerProtocolError("PROTOCOL_MISMATCH");
}

export function createReadyMessage(buildVersion: string, port: number): DesktopServerReadyMessage {
  if (!isBuildVersion(buildVersion) || !Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new DesktopServerProtocolError("STARTUP_FAILED");
  }
  return {
    kind: "ready",
    protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
    buildVersion,
    port,
  };
}

export function createRecoveryCompleteMessage(
  buildVersion: string,
): DesktopServerRecoveryCompleteMessage {
  if (!isBuildVersion(buildVersion)) throw new DesktopServerProtocolError("STARTUP_FAILED");
  return {
    kind: "recovery-complete",
    protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
    buildVersion,
  };
}

export function createErrorMessage(
  buildVersion: string,
  code: DesktopServerErrorCode,
): DesktopServerErrorMessage {
  return {
    kind: "error",
    protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
    buildVersion: isBuildVersion(buildVersion) ? buildVersion : "0.0.0-invalid",
    code,
  };
}

export function serializeDesktopServerMessage(message: DesktopServerMessage): string {
  const line = JSON.stringify(message);
  if (Buffer.byteLength(line, "utf8") > DESKTOP_SERVER_PROTOCOL_MAX_LINE_BYTES) {
    throw new DesktopServerProtocolError("STARTUP_FAILED");
  }
  return `${line}\n`;
}

export function parseDesktopServerMessage(line: string): DesktopServerMessage {
  if (Buffer.byteLength(line, "utf8") > DESKTOP_SERVER_PROTOCOL_MAX_LINE_BYTES) {
    throw new DesktopServerProtocolError("CONTROL_TOO_LARGE");
  }

  let value: unknown;
  try {
    value = JSON.parse(line) as unknown;
  } catch {
    throw new DesktopServerProtocolError("CONTROL_INVALID");
  }
  if (!isRecord(value) || value.protocol !== DESKTOP_SERVER_PROTOCOL_VERSION) {
    throw new DesktopServerProtocolError("PROTOCOL_MISMATCH");
  }

  if (
    value.kind === "ready" &&
    hasExactKeys(value, ["kind", "protocol", "buildVersion", "port"]) &&
    isBuildVersion(value.buildVersion) &&
    Number.isInteger(value.port) &&
    Number(value.port) >= 1 &&
    Number(value.port) <= 65_535
  ) {
    return value as unknown as DesktopServerReadyMessage;
  }

  if (
    value.kind === "recovery-complete" &&
    hasExactKeys(value, ["kind", "protocol", "buildVersion"]) &&
    isBuildVersion(value.buildVersion)
  ) {
    return value as unknown as DesktopServerRecoveryCompleteMessage;
  }

  const errorCodes: readonly DesktopServerErrorCode[] = [
    "PROTOCOL_MISMATCH",
    "BUILD_VERSION_MISMATCH",
    "CONTROL_INVALID",
    "CONTROL_TOO_LARGE",
    "OWNER_ACTIVE",
    "RECOVERY_FAILED",
    "RECOVERY_ROLLED_BACK",
    "STORAGE_AUTHORITY_FAILED",
    "STARTUP_FAILED",
  ];
  if (
    value.kind === "error" &&
    hasExactKeys(value, ["kind", "protocol", "buildVersion", "code"]) &&
    isBuildVersion(value.buildVersion) &&
    typeof value.code === "string" &&
    errorCodes.includes(value.code as DesktopServerErrorCode)
  ) {
    return value as unknown as DesktopServerErrorMessage;
  }

  throw new DesktopServerProtocolError("CONTROL_INVALID");
}

export function parseDesktopServerControl(line: string): DesktopServerControl {
  const value = parseBoundedJson(line, DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES);
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["kind", "protocol"]) ||
    (value.kind !== "admit" && value.kind !== "shutdown") ||
    value.protocol !== DESKTOP_SERVER_PROTOCOL_VERSION
  ) {
    throw new DesktopServerProtocolError(
      isRecord(value) &&
        Object.hasOwn(value, "protocol") &&
        value.protocol !== DESKTOP_SERVER_PROTOCOL_VERSION
        ? "PROTOCOL_MISMATCH"
        : "CONTROL_INVALID",
    );
  }
  return value as unknown as DesktopServerControl;
}
