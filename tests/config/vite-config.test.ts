import { afterEach, describe, expect, it, vi } from "vitest";
import viteConfig from "../../vite.config.js";

const resolveConfig = viteConfig as (context: {
  command: "serve" | "build";
  mode: string;
  isSsrBuild: boolean;
  isPreview: boolean;
}) => Record<string, any>;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Vite backend configuration", () => {
  it("uses validated backend env without copying API_TOKEN into proxy/client config", () => {
    vi.stubEnv("VITE_USE_BACKEND", "true");
    vi.stubEnv("VITE_TAURI_DEV", "true");
    vi.stubEnv("API_HOST", "127.0.0.2");
    vi.stubEnv("API_PORT", "4999");
    vi.stubEnv("API_TOKEN", "local-tauri-secret");

    const config = resolveConfig({
      command: "serve",
      mode: "test",
      isSsrBuild: false,
      isPreview: false,
    });
    const proxy = config.server.proxy["/api"];

    expect(proxy.target).toBe("http://127.0.0.2:4999");
    expect(proxy.headers).toBeUndefined();
    expect(config.define).toBeUndefined();
  });

  it("does not auto-authorize ordinary browser backend proxies", () => {
    vi.stubEnv("VITE_USE_BACKEND", "true");
    vi.stubEnv("VITE_TAURI_DEV", "false");
    vi.stubEnv("API_TOKEN", "browser-secret");

    const config = resolveConfig({
      command: "serve",
      mode: "test",
      isSsrBuild: false,
      isPreview: false,
    });

    expect(config.server.proxy["/api"].headers).toBeUndefined();
  });

  it("strictly validates backend booleans loaded for inline API startup", () => {
    vi.stubEnv("API_SERVE_FRONTEND", "yes");

    expect(() =>
      resolveConfig({
        command: "serve",
        mode: "test",
        isSsrBuild: false,
        isPreview: false,
      }),
    ).toThrow(/API_SERVE_FRONTEND/);
  });
});
