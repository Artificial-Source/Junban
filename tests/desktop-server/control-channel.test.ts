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

  it("makes the first complete admit authoritative across every admit-plus-shutdown byte split", async () => {
    const bytes = Buffer.from(`${DESKTOP_SERVER_ADMIT_FRAME}${shutdownFrame}`);
    const admitLength = Buffer.byteLength(DESKTOP_SERVER_ADMIT_FRAME);

    for (let boundary = 0; boundary <= bytes.byteLength; boundary += 1) {
      const input = new PassThrough();
      const onShutdown = vi.fn();
      const onProtocolError = vi.fn();
      const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });
      let admissionResult: boolean | undefined;
      void channel.waitForAdmission().then((result) => {
        admissionResult = result;
      });

      input.write(bytes.subarray(0, boundary));
      await settleStream();
      expect(admissionResult).toBe(boundary >= admitLength ? true : undefined);

      input.end(bytes.subarray(boundary));
      await expect(channel.waitForAdmission()).resolves.toBe(true);
      await settleStream();

      expect(channel.admitted).toBe(true);
      expect(channel.shutdownReason).toBe("PARENT_SHUTDOWN");
      expect(onShutdown).toHaveBeenCalledOnce();
      expect(onShutdown).toHaveBeenCalledWith("PARENT_SHUTDOWN");
      expect(onProtocolError).not.toHaveBeenCalled();
    }
  });

  it("makes the first complete admit authoritative across every admit-plus-duplicate byte split", async () => {
    const bytes = Buffer.from(`${DESKTOP_SERVER_ADMIT_FRAME}${DESKTOP_SERVER_ADMIT_FRAME}`);
    const admitLength = Buffer.byteLength(DESKTOP_SERVER_ADMIT_FRAME);

    for (let boundary = 0; boundary <= bytes.byteLength; boundary += 1) {
      const input = new PassThrough();
      const onShutdown = vi.fn();
      const onProtocolError = vi.fn();
      const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });
      let admissionResult: boolean | undefined;
      void channel.waitForAdmission().then((result) => {
        admissionResult = result;
      });

      input.write(bytes.subarray(0, boundary));
      await settleStream();
      expect(admissionResult).toBe(boundary >= admitLength ? true : undefined);

      input.end(bytes.subarray(boundary));
      await expect(channel.waitForAdmission()).resolves.toBe(true);
      await settleStream();

      expect(channel.admitted).toBe(true);
      expect(channel.shutdownReason).toBe("CONTROL_INVALID");
      expect(onShutdown).toHaveBeenCalledOnce();
      expect(onShutdown).toHaveBeenCalledWith("CONTROL_INVALID");
      expect(onProtocolError).toHaveBeenCalledOnce();
      expect(onProtocolError).toHaveBeenCalledWith("CONTROL_INVALID");
    }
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

  it("fails closed on malformed post-admit input without revoking startup authority", async () => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const onProtocolError = vi.fn();
    const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });

    input.end(`${DESKTOP_SERVER_ADMIT_FRAME}not-json\n`);
    await expect(channel.waitForAdmission()).resolves.toBe(true);
    await settleStream();

    expect(onProtocolError).toHaveBeenCalledOnce();
    expect(onProtocolError).toHaveBeenCalledWith("CONTROL_INVALID");
    expect(onShutdown).toHaveBeenCalledWith("CONTROL_INVALID");
  });

  it("ignores bytes after a terminal pre-admission shutdown", async () => {
    const input = new PassThrough();
    const onShutdown = vi.fn();
    const onProtocolError = vi.fn();
    const channel = createDesktopServerControlChannel({ input, onShutdown, onProtocolError });

    input.end(`${shutdownFrame}not-json\n`);
    await expect(channel.waitForAdmission()).resolves.toBe(false);
    await settleStream();

    expect(onProtocolError).not.toHaveBeenCalled();
    expect(onShutdown).toHaveBeenCalledOnce();
    expect(onShutdown).toHaveBeenCalledWith("PARENT_SHUTDOWN");
  });
});
