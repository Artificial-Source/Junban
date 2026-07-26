export const MAX_PROTOCOL_BYTES = 1_024;

const PROTOCOL_ERROR_CODES = new Set([
  "PROTOCOL_MISMATCH",
  "BUILD_VERSION_MISMATCH",
  "CONTROL_INVALID",
  "CONTROL_TOO_LARGE",
  "OWNER_ACTIVE",
  "RECOVERY_FAILED",
  "RECOVERY_ROLLED_BACK",
  "STORAGE_AUTHORITY_FAILED",
  "STARTUP_FAILED",
]);

const NODE_SIGNALS = new Set([
  "SIGABRT",
  "SIGALRM",
  "SIGBREAK",
  "SIGBUS",
  "SIGCHLD",
  "SIGCONT",
  "SIGEMT",
  "SIGFPE",
  "SIGHUP",
  "SIGINFO",
  "SIGILL",
  "SIGINT",
  "SIGIO",
  "SIGIOT",
  "SIGKILL",
  "SIGPIPE",
  "SIGPOLL",
  "SIGPROF",
  "SIGPWR",
  "SIGQUIT",
  "SIGSEGV",
  "SIGSTKFLT",
  "SIGSTOP",
  "SIGSYS",
  "SIGTERM",
  "SIGTRAP",
  "SIGTSTP",
  "SIGTTIN",
  "SIGTTOU",
  "SIGURG",
  "SIGUSR1",
  "SIGUSR2",
  "SIGVTALRM",
  "SIGWINCH",
  "SIGXCPU",
  "SIGXFSZ",
]);

function hasExactKeys(value, keys) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

export function parseMessage(line, manifest) {
  if (Buffer.byteLength(line, "utf8") > MAX_PROTOCOL_BYTES) {
    throw new Error("Desktop-server protocol line exceeded its bound");
  }
  const value = JSON.parse(line);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Desktop-server protocol message must be an object");
  }
  if (value.protocol !== manifest.protocol || value.buildVersion !== manifest.appVersion) {
    throw new Error("Desktop-server protocol/build compatibility mismatch");
  }
  if (
    value.kind === "ready" &&
    hasExactKeys(value, ["buildVersion", "kind", "port", "protocol"]) &&
    Number.isInteger(value.port) &&
    value.port >= 1 &&
    value.port <= 65_535
  ) {
    return value;
  }
  if (
    value.kind === "recovery-complete" &&
    hasExactKeys(value, ["buildVersion", "kind", "protocol"])
  ) {
    return value;
  }
  if (
    value.kind === "error" &&
    hasExactKeys(value, ["buildVersion", "code", "kind", "protocol"]) &&
    PROTOCOL_ERROR_CODES.has(value.code)
  ) {
    return value;
  }
  throw new Error("Desktop-server protocol message is invalid");
}

export function classifyEarlyEofStdout(stdout, manifest, oversized = false) {
  if (oversized || stdout.byteLength > MAX_PROTOCOL_BYTES) return { stdout: "oversized" };
  if (stdout.byteLength === 0) return { stdout: "empty" };

  const newline = stdout.indexOf(0x0a);
  if (newline < 0) return { stdout: "invalid" };
  if (stdout.subarray(newline + 1).byteLength > 0) return { stdout: "multiple" };

  try {
    const message = parseMessage(stdout.subarray(0, newline).toString("utf8"), manifest);
    return message.kind === "error"
      ? { stdout: "valid", kind: "error", code: message.code }
      : { stdout: "valid", kind: message.kind };
  } catch {
    return { stdout: "invalid" };
  }
}

function safeExitCode(value) {
  return Number.isInteger(value) ? value : null;
}

function safeSignal(value) {
  if (value === null) return null;
  return typeof value === "string" && NODE_SIGNALS.has(value) ? value : "invalid";
}

export function formatEarlyEofDiagnostic({
  exit,
  stdout,
  manifest,
  oversized,
  databaseAbsent,
  ownerAbsent,
  listenerClosed,
}) {
  const detail = JSON.stringify({
    exitCode: safeExitCode(exit?.code),
    signal: safeSignal(exit?.signal),
    ...classifyEarlyEofStdout(stdout, manifest, oversized),
    databaseAbsent: databaseAbsent === true,
    ownerAbsent: ownerAbsent === true,
    listenerClosed: listenerClosed === true,
  });
  return detail;
}
