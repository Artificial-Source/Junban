import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  createDeferredDesktopShutdown,
  createDesktopServerControlChannel,
} from "../../src/desktop-server/control-channel.js";
import {
  DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES,
  DESKTOP_SERVER_PROTOCOL_VERSION,
} from "../../src/desktop-server/protocol.js";

async function settleStream(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

describe("desktop-server stdin control channel", () => {
  it("preserves an EOF request that arrives before lifecycle creation", () => {
    const deferredShutdown = createDeferredDesktopShutdown();
    const handler = vi.fn();

    deferredShutdown.request("PARENT_EOF");
    deferredShutdown.request("CONTROL_INVALID");
    expect(handler).not.toHaveBeenCalled();

    deferredShutdown.bind(handler);
    expect(handler).toHaveBeenCalledOnce();
    expect(handler).toHaveBeenCalledWith("PARENT_EOF");
  });

  it("requests graceful shutdown for one valid control line", async () => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const onProtocolError = vi.fn();
    createDesktopServerControlChannel({ input, onShutdown, onProtocolError });

    input.write(
      `${JSON.stringify({ kind: "shutdown", protocol: DESKTOP_SERVER_PROTOCOL_VERSION })}\n`,
    );
    await settleStream();

    expect(onShutdown).toHaveBeenCalledOnce();
    expect(onShutdown).toHaveBeenCalledWith("PARENT_SHUTDOWN");
    expect(onProtocolError).not.toHaveBeenCalled();
  });

  it("treats clean stdin EOF as parent death", async () => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const channel = createDesktopServerControlChannel({
      input,
      onShutdown,
      onProtocolError: vi.fn(),
    });

    input.end();
    await settleStream();

    expect(onShutdown).toHaveBeenCalledOnce();
    expect(onShutdown).toHaveBeenCalledWith("PARENT_EOF");
    expect(channel.shutdownRequested).toBe(true);
    expect(channel.shutdownReason).toBe("PARENT_EOF");
  });

  it("fails closed once for malformed or oversized input", async () => {
    for (const [payload, expectedReason, expectedCode] of [
      ["not-json\n", "CONTROL_INVALID", "CONTROL_INVALID"],
      [
        "x".repeat(DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES + 1),
        "CONTROL_TOO_LARGE",
        "CONTROL_TOO_LARGE",
      ],
    ] as const) {
      const input = new PassThrough();
      const onShutdown = vi.fn();
      const onProtocolError = vi.fn();
      createDesktopServerControlChannel({ input, onShutdown, onProtocolError });

      input.write(payload);
      input.end();
      await settleStream();

      expect(onProtocolError).toHaveBeenCalledOnce();
      expect(onProtocolError).toHaveBeenCalledWith(expectedCode);
      expect(onShutdown).toHaveBeenCalledOnce();
      expect(onShutdown).toHaveBeenCalledWith(expectedReason);
    }
  });

  it("rejects extra control lines instead of accepting an ambiguous command", async () => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const onProtocolError = vi.fn();
    createDesktopServerControlChannel({ input, onShutdown, onProtocolError });
    const command = JSON.stringify({ kind: "shutdown", protocol: DESKTOP_SERVER_PROTOCOL_VERSION });

    input.write(`${command}\n${command}\n`);
    await settleStream();

    expect(onProtocolError).toHaveBeenCalledWith("CONTROL_INVALID");
    expect(onShutdown).toHaveBeenCalledWith("CONTROL_INVALID");
  });
});
