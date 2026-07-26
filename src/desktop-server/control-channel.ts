import type { Readable } from "node:stream";
import {
  DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES,
  DesktopServerProtocolError,
  parseDesktopServerControl,
  type DesktopServerErrorCode,
} from "./protocol.js";

export type DesktopServerShutdownReason =
  | "PARENT_SHUTDOWN"
  | "PARENT_EOF"
  | "CONTROL_INVALID"
  | "CONTROL_TOO_LARGE"
  | "PROTOCOL_MISMATCH"
  | "STARTUP_FAILED";

export interface DesktopServerControlChannelOptions {
  input: Readable;
  onShutdown: (reason: DesktopServerShutdownReason) => void;
  onProtocolError: (code: DesktopServerErrorCode) => void;
}

export interface DesktopServerControlChannel {
  readonly admitted: boolean;
  readonly shutdownRequested: boolean;
  readonly shutdownReason: DesktopServerShutdownReason | undefined;
  waitForAdmission: () => Promise<boolean>;
  close: () => void;
}

export interface DeferredDesktopShutdown {
  request: (reason: DesktopServerShutdownReason) => void;
  bind: (handler: (reason: DesktopServerShutdownReason) => void) => void;
}

/** Preserve an early EOF/control request until the server lifecycle exists. */
export function createDeferredDesktopShutdown(): DeferredDesktopShutdown {
  let pending: DesktopServerShutdownReason | undefined;
  let handler: ((reason: DesktopServerShutdownReason) => void) | undefined;
  let dispatched = false;

  const dispatch = (): void => {
    if (dispatched || !pending || !handler) return;
    dispatched = true;
    handler(pending);
  };

  return {
    request: (reason) => {
      pending ??= reason;
      dispatch();
    },
    bind: (nextHandler) => {
      if (handler) throw new Error("Desktop shutdown handler is already bound");
      handler = nextHandler;
      dispatch();
    },
  };
}

/**
 * Own the desktop parent's private stdin admission and liveness channel. The
 * first terminal cause wins; every buffered line remains within the wire bound.
 */
export function createDesktopServerControlChannel({
  input,
  onShutdown,
  onProtocolError,
}: DesktopServerControlChannelOptions): DesktopServerControlChannel {
  let buffered = Buffer.alloc(0);
  let stopped = false;
  let admitted = false;
  let shutdownRequested = false;
  let shutdownReason: DesktopServerShutdownReason | undefined;
  let settleAdmission!: (value: boolean) => void;
  let admissionSettled = false;
  const admission = new Promise<boolean>((resolve) => {
    settleAdmission = resolve;
  });

  const resolveAdmission = (value: boolean): void => {
    if (admissionSettled) return;
    admissionSettled = true;
    settleAdmission(value);
  };

  const removeHandlers = (): void => {
    input.off("data", onData);
    input.off("end", onEnd);
    input.off("error", onInputError);
  };

  const stop = (reason: DesktopServerShutdownReason, errorCode?: DesktopServerErrorCode): void => {
    if (stopped) return;
    stopped = true;
    shutdownRequested = true;
    shutdownReason = reason;
    removeHandlers();
    input.pause();
    resolveAdmission(admitted && reason === "PARENT_SHUTDOWN");
    if (errorCode) onProtocolError(errorCode);
    onShutdown(reason);
  };

  const fail = (error: unknown): void => {
    const code =
      error instanceof DesktopServerProtocolError ? error.code : ("CONTROL_INVALID" as const);
    const reason: DesktopServerShutdownReason =
      code === "CONTROL_TOO_LARGE"
        ? "CONTROL_TOO_LARGE"
        : code === "PROTOCOL_MISMATCH"
          ? "PROTOCOL_MISMATCH"
          : "CONTROL_INVALID";
    stop(reason, code);
  };

  const consumeLine = (line: Buffer, hasTrailingInput: boolean): void => {
    try {
      const control = parseDesktopServerControl(line.toString("utf8"));
      if (control.kind === "admit") {
        if (admitted) throw new DesktopServerProtocolError("CONTROL_INVALID");
        admitted = true;
        return;
      }
      if (hasTrailingInput) throw new DesktopServerProtocolError("CONTROL_INVALID");
      stop("PARENT_SHUTDOWN");
    } catch (error) {
      fail(error);
    }
  };

  function onData(chunk: Buffer | string): void {
    if (stopped) return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let offset = 0;

    while (!stopped && offset < bytes.byteLength) {
      const newline = bytes.indexOf(0x0a, offset);
      const end = newline < 0 ? bytes.byteLength : newline;
      const segment = bytes.subarray(offset, end);
      if (segment.byteLength > DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES - buffered.byteLength) {
        fail(new DesktopServerProtocolError("CONTROL_TOO_LARGE"));
        return;
      }
      if (segment.byteLength > 0) {
        buffered =
          buffered.byteLength === 0 ? Buffer.from(segment) : Buffer.concat([buffered, segment]);
      }
      if (newline < 0) return;

      const line = buffered;
      buffered = Buffer.alloc(0);
      offset = newline + 1;
      consumeLine(line, offset < bytes.byteLength);
    }
    if (admitted && buffered.byteLength === 0) resolveAdmission(true);
  }

  function onEnd(): void {
    if (stopped) return;
    if (buffered.byteLength > 0) {
      fail(new DesktopServerProtocolError("CONTROL_INVALID"));
      return;
    }
    stop("PARENT_EOF");
  }

  function onInputError(): void {
    fail(new DesktopServerProtocolError("CONTROL_INVALID"));
  }

  input.on("data", onData);
  input.on("end", onEnd);
  input.on("error", onInputError);
  input.resume();

  return {
    get admitted() {
      return admitted;
    },
    get shutdownRequested() {
      return shutdownRequested;
    },
    get shutdownReason() {
      return shutdownReason;
    },
    waitForAdmission: () => admission,
    close: () => {
      if (stopped) return;
      stopped = true;
      removeHandlers();
      input.pause();
      resolveAdmission(false);
    },
  };
}
