import { describe, expect, it } from "vitest";
import {
  createErrorMessage,
  createReadyMessage,
  createRecoveryCompleteMessage,
  desktopServerOperation,
  DESKTOP_RECOVERY_OPERATION,
  DESKTOP_SERVER_ADMIT_FRAME,
  DESKTOP_SERVER_ENV,
  DESKTOP_SERVER_PROTOCOL_MAX_LINE_BYTES,
  DESKTOP_SERVER_PROTOCOL_VERSION,
  parseDesktopServerControl,
  parseDesktopServerMessage,
  serializeDesktopServerMessage,
  validateDesktopServerContract,
} from "../../src/desktop-server/protocol.js";

const buildVersion = "1.2.3";

function sidecarEnvironment(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    [DESKTOP_SERVER_ENV.mode]: "1",
    [DESKTOP_SERVER_ENV.protocol]: String(DESKTOP_SERVER_PROTOCOL_VERSION),
    [DESKTOP_SERVER_ENV.expectedBuildVersion]: buildVersion,
    ...overrides,
  };
}

describe("desktop-server protocol", () => {
  it("is dormant unless the explicit sidecar mode variable is present", () => {
    expect(validateDesktopServerContract({}, buildVersion)).toBeNull();
  });

  it("requires exact protocol, build, and one-shot operation compatibility before startup", () => {
    expect(validateDesktopServerContract(sidecarEnvironment(), buildVersion)).toEqual({
      protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
      buildVersion,
    });
    expect(desktopServerOperation(sidecarEnvironment())).toBe("serve");
    expect(
      desktopServerOperation(
        sidecarEnvironment({ [DESKTOP_SERVER_ENV.operation]: DESKTOP_RECOVERY_OPERATION }),
      ),
    ).toBe(DESKTOP_RECOVERY_OPERATION);
    expect(() =>
      desktopServerOperation(
        sidecarEnvironment({ [DESKTOP_SERVER_ENV.operation]: "unknown-operation" }),
      ),
    ).toThrowError("PROTOCOL_MISMATCH");
    expect(() =>
      validateDesktopServerContract(
        sidecarEnvironment({
          [DESKTOP_SERVER_ENV.protocol]: String(DESKTOP_SERVER_PROTOCOL_VERSION + 1),
        }),
        buildVersion,
      ),
    ).toThrowError("PROTOCOL_MISMATCH");
    expect(() =>
      validateDesktopServerContract(
        sidecarEnvironment({ [DESKTOP_SERVER_ENV.expectedBuildVersion]: "1.2.4" }),
        buildVersion,
      ),
    ).toThrowError("BUILD_VERSION_MISMATCH");
  });

  it("round-trips bounded ready and error messages without extensible secret fields", () => {
    const ready = createReadyMessage(buildVersion, 4822);
    const line = serializeDesktopServerMessage(ready);
    expect(Buffer.byteLength(line)).toBeLessThanOrEqual(DESKTOP_SERVER_PROTOCOL_MAX_LINE_BYTES);
    expect(parseDesktopServerMessage(line.trimEnd())).toEqual(ready);

    const recovered = createRecoveryCompleteMessage(buildVersion);
    expect(parseDesktopServerMessage(serializeDesktopServerMessage(recovered).trimEnd())).toEqual(
      recovered,
    );

    const error = createErrorMessage(buildVersion, "RECOVERY_FAILED");
    expect(parseDesktopServerMessage(serializeDesktopServerMessage(error).trimEnd())).toEqual(
      error,
    );
    expect(() =>
      parseDesktopServerMessage(
        JSON.stringify({ ...ready, apiToken: "must-not-be-admitted", databasePath: "/private" }),
      ),
    ).toThrowError("CONTROL_INVALID");
  });

  it("accepts only the exact admission and shutdown control shapes", () => {
    expect(DESKTOP_SERVER_PROTOCOL_VERSION).toBe(2);
    expect(DESKTOP_SERVER_ADMIT_FRAME).toBe('{"kind":"admit","protocol":2}\n');
    expect(parseDesktopServerControl(DESKTOP_SERVER_ADMIT_FRAME.trimEnd())).toEqual({
      kind: "admit",
      protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
    });
    expect(
      parseDesktopServerControl(
        JSON.stringify({ kind: "shutdown", protocol: DESKTOP_SERVER_PROTOCOL_VERSION }),
      ),
    ).toEqual({ kind: "shutdown", protocol: DESKTOP_SERVER_PROTOCOL_VERSION });
    expect(() =>
      parseDesktopServerControl(
        JSON.stringify({
          kind: "shutdown",
          protocol: DESKTOP_SERVER_PROTOCOL_VERSION,
          token: "not-allowed",
        }),
      ),
    ).toThrowError("CONTROL_INVALID");
    expect(() => parseDesktopServerControl("x".repeat(1_025))).toThrowError("CONTROL_TOO_LARGE");
  });
});
