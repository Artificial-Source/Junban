import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  createDeferredDesktopShutdown,
  createDesktopServerControlChannel,
} from "../../src/desktop-server/control-channel.js";
import {
  DESKTOP_SERVER_ADMIT_FRAME,
  DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES,
  DESKTOP_SERVER_PROTOCOL_VERSION,
} from "../../src/desktop-server/protocol.js";

async function settleStream(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

const shutdownFrame = `${JSON.stringify({
  kind: "shutdown",
  protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
})}\n`;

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

  it.each([1, 7, Buffer.byteLength(DESKTOP_SERVER_ADMIT_FRAME) - 1])(
    "accepts exact admission split at byte %i and keeps the channel for shutdown",
    async (boundary) => {
      const input = new PassThrough();
      const onShutdown = vi.fn();
      const onProtocolError = vi.fn();
      const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });
      const bytes = Buffer.from(DESKTOP_SERVER_ADMIT_FRAME);

      input.write(bytes.subarray(0, boundary));
      await settleStream();
      expect(channel.admitted).toBe(false);
      input.write(bytes.subarray(boundary));
      await expect(channel.waitForAdmission()).resolves.toBe(true);
      expect(channel.admitted).toBe(true);

      input.write(shutdownFrame);
      await settleStream();
      expect(onProtocolError).not.toHaveBeenCalled();
      expect(onShutdown).toHaveBeenCalledOnce();
      expect(onShutdown).toHaveBeenCalledWith("PARENT_SHUTDOWN");
    },
  );

  it("does not release admission while a coalesced follow-up frame is partial", async () => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const onProtocolError = vi.fn();
    const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });
    let settled = false;
    void channel.waitForAdmission().then(() => (settled = true));

    input.write(`${DESKTOP_SERVER_ADMIT_FRAME}{"kind":"shutdown"`);
    await settleStream();
    expect(channel.admitted).toBe(true);
    expect(settled).toBe(false);

    input.write(`,"protocol":${DESKTOP_SERVER_PROTOCOL_VERSION}}\n`);
    await expect(channel.waitForAdmission()).resolves.toBe(true);
    expect(onProtocolError).not.toHaveBeenCalled();
    expect(onShutdown).toHaveBeenCalledWith("PARENT_SHUTDOWN");
  });

  it("accepts coalesced admit plus shutdown without starting a second command", async () => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const onProtocolError = vi.fn();
    const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });

    input.end(`${DESKTOP_SERVER_ADMIT_FRAME}${shutdownFrame}`);
    await expect(channel.waitForAdmission()).resolves.toBe(true);
    await settleStream();

    expect(channel.admitted).toBe(true);
    expect(channel.shutdownReason).toBe("PARENT_SHUTDOWN");
    expect(onShutdown).toHaveBeenCalledOnce();
    expect(onProtocolError).not.toHaveBeenCalled();
  });

  it.each([
    ["EOF", "PARENT_EOF"],
    ["shutdown", "PARENT_SHUTDOWN"],
  ] as const)("terminates cleanly before admission on %s", async (kind, reason) => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const channel = createDesktopServerControlChannel({
      input,
      onShutdown,
      onProtocolError: vi.fn(),
    });

    input.end(kind === "shutdown" ? shutdownFrame : undefined);
    await expect(channel.waitForAdmission()).resolves.toBe(false);
    await settleStream();

    expect(channel.admitted).toBe(false);
    expect(channel.shutdownRequested).toBe(true);
    expect(channel.shutdownReason).toBe(reason);
    expect(onShutdown).toHaveBeenCalledWith(reason);
  });

  it("treats clean post-admission EOF as parent death", async () => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const channel = createDesktopServerControlChannel({
      input,
      onShutdown,
      onProtocolError: vi.fn(),
    });

    input.write(DESKTOP_SERVER_ADMIT_FRAME);
    await expect(channel.waitForAdmission()).resolves.toBe(true);
    input.end();
    await settleStream();

    expect(onShutdown).toHaveBeenCalledOnce();
    expect(onShutdown).toHaveBeenCalledWith("PARENT_EOF");
    expect(channel.shutdownReason).toBe("PARENT_EOF");
  });

  it.each([
    ["not-json\n", "CONTROL_INVALID", "CONTROL_INVALID"],
    [
      `${JSON.stringify({ kind: "admit", protocol: DESKTOP_SERVER_PROTOCOL_VERSION + 1 })}\n`,
      "PROTOCOL_MISMATCH",
      "PROTOCOL_MISMATCH",
    ],
    [
      `${JSON.stringify({ kind: "unknown", protocol: DESKTOP_SERVER_PROTOCOL_VERSION })}\n`,
      "CONTROL_INVALID",
      "CONTROL_INVALID",
    ],
    [
      "x".repeat(DESKTOP_SERVER_CONTROL_MAX_LINE_BYTES + 1),
      "CONTROL_TOO_LARGE",
      "CONTROL_TOO_LARGE",
    ],
  ] as const)(
    "fails closed before admission for bounded invalid input",
    async (payload, reason, code) => {
      const input = new PassThrough();
      const onShutdown = vi.fn();
      const onProtocolError = vi.fn();
      const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });

      input.end(payload);
      await expect(channel.waitForAdmission()).resolves.toBe(false);
      await settleStream();

      expect(onProtocolError).toHaveBeenCalledOnce();
      expect(onProtocolError).toHaveBeenCalledWith(code);
      expect(onShutdown).toHaveBeenCalledOnce();
      expect(onShutdown).toHaveBeenCalledWith(reason);
    },
  );

  it("rejects duplicate admission, extra shutdown frames, and malformed post-admit input", async () => {
    for (const payload of [
      `${DESKTOP_SERVER_ADMIT_FRAME}${DESKTOP_SERVER_ADMIT_FRAME}`,
      `${DESKTOP_SERVER_ADMIT_FRAME}not-json\n`,
      `${shutdownFrame}${shutdownFrame}`,
    ]) {
      const input = new PassThrough();
      const onShutdown = vi.fn();
      const onProtocolError = vi.fn();
      const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });

      input.write(payload);
      await settleStream();

      expect(onProtocolError).toHaveBeenCalledOnce();
      expect(onProtocolError).toHaveBeenCalledWith("CONTROL_INVALID");
      expect(onShutdown).toHaveBeenCalledWith("CONTROL_INVALID");
      await expect(channel.waitForAdmission()).resolves.toBe(false);
    }
  });
});
