import { DESKTOP_SERVER_PROTOCOL_MAX_LINE_BYTES, type DesktopServerErrorCode } from "./protocol.js";

export const DESKTOP_SERVER_STARTUP_DIAGNOSTIC_MAX_BYTES = DESKTOP_SERVER_PROTOCOL_MAX_LINE_BYTES;
export const DESKTOP_SERVER_STARTUP_DIAGNOSTIC_MAX_CAUSES = 4;

const ERRNO_CODE_RE = /^E[A-Z0-9_]{1,31}$/;
const SYSCALL_RE = /^[a-z][a-z0-9_]{0,31}$/;

type DiagnosticCause = {
  code?: string;
  syscall?: string;
};

function safeProperty(value: object, key: "code" | "syscall" | "cause"): unknown {
  try {
    return Reflect.get(value, key);
  } catch {
    return undefined;
  }
}

function diagnosticCauses(error: unknown): DiagnosticCause[] {
  const causes: DiagnosticCause[] = [];
  const visited = new Set<object>();
  let current = error;
  let depth = 0;

  while (
    current !== null &&
    (typeof current === "object" || typeof current === "function") &&
    depth < DESKTOP_SERVER_STARTUP_DIAGNOSTIC_MAX_CAUSES
  ) {
    const record = current as object;
    if (visited.has(record)) break;
    visited.add(record);
    depth += 1;

    const rawCode = safeProperty(record, "code");
    const rawSyscall = safeProperty(record, "syscall");
    const code = typeof rawCode === "string" && ERRNO_CODE_RE.test(rawCode) ? rawCode : undefined;
    const syscall =
      typeof rawSyscall === "string" && SYSCALL_RE.test(rawSyscall) ? rawSyscall : undefined;
    if (code !== undefined || syscall !== undefined) causes.push({ code, syscall });

    current = safeProperty(record, "cause");
  }

  return causes;
}

export function serializeDesktopServerStartupDiagnostic(
  protocolErrorCode: DesktopServerErrorCode,
  error: unknown,
): string {
  const diagnostic = `${JSON.stringify({
    level: "error",
    module: "desktop-server",
    code: protocolErrorCode,
    causes: diagnosticCauses(error),
  })}\n`;

  if (Buffer.byteLength(diagnostic, "utf8") <= DESKTOP_SERVER_STARTUP_DIAGNOSTIC_MAX_BYTES) {
    return diagnostic;
  }

  return `${JSON.stringify({
    level: "error",
    module: "desktop-server",
    code: protocolErrorCode,
    causes: [],
  })}\n`;
}
