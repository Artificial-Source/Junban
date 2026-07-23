import {
  DESKTOP_RUNTIME_PROTOCOL_VERSION,
  getDesktopRuntimeConfig,
  installDesktopRuntimeConfig,
  normalizeDesktopRuntimeError,
  resetDesktopRuntimeConfigForTests,
  validateDesktopRuntimeConfig,
} from "../../src/ui/desktop-runtime-config.js";

const VALID = {
  protocol: DESKTOP_RUNTIME_PROTOCOL_VERSION,
  buildVersion: "1.0.19",
  port: 4822,
  apiBase: "http://127.0.0.1:4822/api",
  apiToken: "a".repeat(64),
  logLocation: "AppData/desktop-runtime/logs/sidecar.log",
};

afterEach(() => {
  resetDesktopRuntimeConfigForTests();
});

describe("packaged desktop runtime config", () => {
  it("accepts only the exact protocol, build, loopback URL, and token shape", () => {
    const config = validateDesktopRuntimeConfig(VALID, "1.0.19");
    expect(config).toEqual(VALID);
    expect(Object.isFrozen(config)).toBe(true);

    for (const invalid of [
      { ...VALID, protocol: 2 },
      { ...VALID, buildVersion: "1.0.18" },
      { ...VALID, apiBase: "http://localhost:4822/api" },
      { ...VALID, apiBase: `http://127.0.0.1:4822/api?token=${VALID.apiToken}` },
      { ...VALID, apiToken: "short" },
      { ...VALID, unknown: true },
    ]) {
      expect(() => validateDesktopRuntimeConfig(invalid, "1.0.19")).toThrow(
        /DESKTOP_RUNTIME_RESPONSE_/,
      );
    }
  });

  it("joins repeated equivalent native config responses but rejects implicit replacement", () => {
    const first = validateDesktopRuntimeConfig(VALID, "1.0.19");
    const equivalent = validateDesktopRuntimeConfig({ ...VALID }, "1.0.19");
    installDesktopRuntimeConfig(first);
    expect(() => installDesktopRuntimeConfig(equivalent)).not.toThrow();
    expect(getDesktopRuntimeConfig()).toBe(first);
    expect(() =>
      installDesktopRuntimeConfig(
        validateDesktopRuntimeConfig(
          { ...VALID, port: 4933, apiBase: "http://127.0.0.1:4933/api" },
          "1.0.19",
        ),
      ),
    ).toThrow("DESKTOP_RUNTIME_ALREADY_INSTALLED");
  });

  it("keeps the credential in memory and redacts untrusted native errors", () => {
    const config = validateDesktopRuntimeConfig(VALID, "1.0.19");
    installDesktopRuntimeConfig(config);
    expect(getDesktopRuntimeConfig()).toBe(config);
    expect(localStorage.getItem("junban.remoteApiToken")).toBeNull();

    expect(
      normalizeDesktopRuntimeError({
        code: `bad ${VALID.apiToken}`,
        message: VALID.apiToken.repeat(10),
        logLocation: "/private/user/path.log",
      }),
    ).toEqual({
      code: "DESKTOP_RUNTIME_STARTUP_FAILED",
      message: "Junban could not safely start its desktop server.",
      logLocation: "AppData/desktop-runtime/logs/sidecar.log",
    });
  });
});
