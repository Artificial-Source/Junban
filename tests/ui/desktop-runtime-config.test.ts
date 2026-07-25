import { APP_VERSION } from "../../src/config/defaults.js";
import {
  DESKTOP_RUNTIME_DATABASE_LOCATION,
  DESKTOP_RUNTIME_PROTOCOL_VERSION,
  getDesktopRuntimeAuthorityConfig,
  getDesktopRuntimeConfig,
  getPackagedDesktopAutostartEnabled,
  getPackagedDesktopApiTokenForTrustedMain,
  installDesktopRuntimeConfig,
  loadPackagedDesktopRuntimeConfig,
  normalizeDesktopRuntimeError,
  resetDesktopRuntimeConfigForTests,
  retryPackagedDesktopRuntimeConfig,
  mutatePackagedDesktopAutostartEnabled,
  rotatePackagedDesktopApiToken,
  setPackagedDesktopHostedAccess,
  validateDesktopRuntimeConfig,
  validateDesktopRuntimeConnectionConfig,
} from "../../src/ui/desktop-runtime-config.js";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
const autostart = vi.hoisted(() => ({
  enabled: false,
  enable: vi.fn(async () => {
    autostart.enabled = true;
  }),
  disable: vi.fn(async () => {
    autostart.enabled = false;
  }),
  isEnabled: vi.fn(async () => autostart.enabled),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("@tauri-apps/plugin-autostart", () => ({
  enable: autostart.enable,
  disable: autostart.disable,
  isEnabled: autostart.isEnabled,
}));

const CONNECTION = {
  protocol: DESKTOP_RUNTIME_PROTOCOL_VERSION,
  buildVersion: APP_VERSION,
  port: 4822,
  apiBase: "http://127.0.0.1:4822/api",
  apiToken: "a".repeat(64),
  logLocation: "AppData/desktop-runtime/logs/sidecar.log" as const,
};

const VALID = {
  ...CONNECTION,
  hostedAccess: true,
  hostnames: ["device.tailnet.ts.net"],
  configGeneration: 3,
  databaseLocation: DESKTOP_RUNTIME_DATABASE_LOCATION,
  tailscaleServeCommand: "tailscale serve --bg http://127.0.0.1:4822",
  servedUrls: ["https://device.tailnet.ts.net"],
};

beforeEach(() => {
  vi.stubGlobal("__JUNBAN_APP_VERSION__", APP_VERSION);
});

afterEach(() => {
  resetDesktopRuntimeConfigForTests();
  autostart.enabled = false;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("packaged desktop runtime config", () => {
  it("accepts only the exact authority, loopback URL, hostnames, and token shape", () => {
    const config = validateDesktopRuntimeConfig({ ...VALID }, APP_VERSION);
    expect(config).toEqual(VALID);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.hostnames)).toBe(true);

    for (const invalid of [
      { ...VALID, protocol: 2 },
      { ...VALID, buildVersion: "1.0.18" },
      { ...VALID, apiBase: "http://localhost:4822/api" },
      { ...VALID, apiBase: `http://127.0.0.1:4822/api?token=${VALID.apiToken}` },
      { ...VALID, apiToken: "short" },
      { ...VALID, configGeneration: 0 },
      { ...VALID, hostedAccess: true, hostnames: [], servedUrls: [] },
      { ...VALID, hostnames: ["Device.tailnet.ts.net"] },
      { ...VALID, hostnames: ["device.tailnet.ts.net:443"] },
      {
        ...VALID,
        hostnames: ["xn--xample-9ua.ts.net"],
        servedUrls: ["https://xn--xample-9ua.ts.net"],
      },
      { ...VALID, hostnames: ["127.0.0.1"], servedUrls: ["https://127.0.0.1"] },
      {
        ...VALID,
        hostnames: ["device.localhost"],
        servedUrls: ["https://device.localhost"],
      },
      { ...VALID, servedUrls: ["https://other.tailnet.ts.net"] },
      { ...VALID, tailscaleServeCommand: "tailscale serve 4822" },
      { ...VALID, databaseLocation: "/home/user/.local/share/junban.db" },
      { ...VALID, unknown: true },
    ]) {
      expect(() => validateDesktopRuntimeConfig(invalid, APP_VERSION)).toThrow(
        /DESKTOP_RUNTIME_RESPONSE_/,
      );
    }
  });

  it("validates the exact smaller Quick Capture connection without authority metadata", () => {
    expect(validateDesktopRuntimeConnectionConfig({ ...CONNECTION }, APP_VERSION)).toEqual(
      CONNECTION,
    );
    expect(() =>
      validateDesktopRuntimeConnectionConfig({ ...CONNECTION, hostnames: [] }, APP_VERSION),
    ).toThrow("DESKTOP_RUNTIME_RESPONSE_INVALID");
  });

  it("joins equivalent responses, rejects implicit replacement, and allows explicit recovery", () => {
    const first = validateDesktopRuntimeConfig({ ...VALID }, APP_VERSION);
    const equivalent = validateDesktopRuntimeConfig({ ...VALID }, APP_VERSION);
    installDesktopRuntimeConfig(first);
    expect(() => installDesktopRuntimeConfig(equivalent)).not.toThrow();
    expect(getDesktopRuntimeConfig()).toBe(first);
    expect(getDesktopRuntimeAuthorityConfig()).toBe(equivalent);

    const replacement = validateDesktopRuntimeConfig(
      {
        ...VALID,
        port: 4933,
        apiBase: "http://127.0.0.1:4933/api",
        apiToken: "b".repeat(64),
        configGeneration: 4,
        tailscaleServeCommand: "tailscale serve --bg http://127.0.0.1:4933",
      },
      APP_VERSION,
    );
    expect(() => installDesktopRuntimeConfig(replacement)).toThrow(
      "DESKTOP_RUNTIME_ALREADY_INSTALLED",
    );
    expect(() => installDesktopRuntimeConfig(replacement, true)).not.toThrow();
    expect(getDesktopRuntimeConfig()).toBe(replacement);
    expect(getDesktopRuntimeAuthorityConfig()).toBe(replacement);
    expect(getPackagedDesktopApiTokenForTrustedMain()).toBe("b".repeat(64));
  });

  it("replaces stale in-memory authority when retry recovers a post-write restart failure", async () => {
    const recovered = {
      ...VALID,
      hostedAccess: false,
      hostnames: ["device.tailnet.ts.net"],
      configGeneration: 4,
      servedUrls: ["https://device.tailnet.ts.net"],
    };
    const rotated = { ...recovered, apiToken: "c".repeat(64) };
    native.invoke.mockImplementation(async (command: string) => {
      if (command === "desktop_runtime_config") return { ...VALID };
      if (command === "desktop_runtime_set_hosted_access") {
        throw new Error("DESKTOP_SIDECAR_STARTUP_FAILED");
      }
      if (command === "desktop_runtime_retry") return recovered;
      if (command === "desktop_runtime_rotate_token") return rotated;
      throw new Error(`unexpected command: ${command}`);
    });

    await loadPackagedDesktopRuntimeConfig();
    await expect(setPackagedDesktopHostedAccess(false, ["device.tailnet.ts.net"])).rejects.toThrow(
      "DESKTOP_SIDECAR_STARTUP_FAILED",
    );
    await expect(retryPackagedDesktopRuntimeConfig()).resolves.toEqual(recovered);
    expect(getDesktopRuntimeConfig()).toBe(recovered);
    expect(getDesktopRuntimeAuthorityConfig()?.configGeneration).toBe(4);
    await expect(rotatePackagedDesktopApiToken()).resolves.toEqual(rotated);
    expect(getDesktopRuntimeConfig()).toBe(rotated);
    expect(getPackagedDesktopApiTokenForTrustedMain()).toBe("c".repeat(64));
    expect(native.invoke.mock.calls.map(([command]) => command)).toEqual([
      "desktop_runtime_config",
      "desktop_runtime_set_hosted_access",
      "desktop_runtime_retry",
      "desktop_runtime_rotate_token",
    ]);
  });

  it("splits autostart mutation from status read so verification is distinct", async () => {
    // Status read is independent and does not mutate.
    await expect(getPackagedDesktopAutostartEnabled()).resolves.toBe(false);
    expect(autostart.enable).not.toHaveBeenCalled();
    expect(autostart.disable).not.toHaveBeenCalled();

    // Mutation performs only enable/disable and does not verify.
    await expect(mutatePackagedDesktopAutostartEnabled(true)).resolves.toBeUndefined();
    expect(autostart.enable).toHaveBeenCalledOnce();
    expect(autostart.disable).not.toHaveBeenCalled();

    await expect(mutatePackagedDesktopAutostartEnabled(false)).resolves.toBeUndefined();
    expect(autostart.disable).toHaveBeenCalledOnce();
  });

  it("keeps the credential in memory and redacts untrusted native errors", () => {
    const config = validateDesktopRuntimeConfig({ ...VALID }, APP_VERSION);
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
