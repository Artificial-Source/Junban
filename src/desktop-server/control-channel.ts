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
  readonly shutdownRequested: boolean;
  readonly shutdownReason: DesktopServerShutdownReason | undefined;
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
 * Own the desktop parent's private stdin liveness channel. The first shutdown
 * cause wins; malformed, oversized, and mismatched input all fail closed.
 */
export function createDesktopServerControlChannel({
  input,
  onShutdown,
  onProtocolError,
}: DesktopServerControlChannelOptions): DesktopServerControlChannel {
  let buffered = Buffer.alloc(0);
  let stopped = false;
  let shutdownRequested = false;
  let shutdownReason: DesktopServerShutdownReason | undefined;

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

  const consumeLine = (line: Buffer): void => {
    try {
      parseDesktopServerControl(line.toString("utf8"));
      stop("PARENT_SHUTDOWN");
    } catch (error) {
      fail(error);
    }
  };

  function onData(chunk: Buffer | string): void {
    if (stopped) return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    if (bytes.byteLength > DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES - buffered.byteLength) {
      fail(new DesktopServerProtocolError("CONTROL_TOO_LARGE"));
      return;
    }
    buffered = Buffer.concat([buffered, bytes]);

    const newline = buffered.indexOf(0x0a);
    if (newline < 0) return;

    const line = buffered.subarray(0, newline);
    const trailing = buffered.subarray(newline + 1);
    if (trailing.byteLength > 0) {
      fail(new DesktopServerProtocolError("CONTROL_INVALID"));
      return;
    }
    consumeLine(line);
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
    get shutdownRequested() {
      return shutdownRequested;
    },
    get shutdownReason() {
      return shutdownReason;
    },
    close: () => {
      if (stopped) return;
      stopped = true;
      removeHandlers();
      input.pause();
    },
  };
}
