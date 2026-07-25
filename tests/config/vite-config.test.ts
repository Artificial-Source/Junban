import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import packageMetadata from "../../package.json";
import viteConfig from "../../vite.config.js";

const { viteStaticCopySpy } = vi.hoisted(() => ({ viteStaticCopySpy: vi.fn() }));

vi.mock("vite-plugin-static-copy", () => ({ viteStaticCopy: viteStaticCopySpy }));

const resolveConfig = viteConfig as (context: {
  command: "serve" | "build";
  mode: string;
  isSsrBuild: boolean;
  isPreview: boolean;
}) => Record<string, any>;

const originalCwd = process.cwd();
const tempDirs: string[] = [];

function useEnvDirectory(files: Record<string, string>): void {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "junban-vite-env-"));
  tempDirs.push(cwd);
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(cwd, name), content);
  }
  process.chdir(cwd);
}

afterEach(() => {
  process.chdir(originalCwd);
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("Vite configuration", () => {
  it("preserves static voice runtime asset copy targets", () => {
    resolveConfig({
      command: "build",
      mode: "test",
      isSsrBuild: false,
      isPreview: false,
    });

    expect(viteStaticCopySpy).toHaveBeenLastCalledWith({
      targets: [
        {
          src: "node_modules/@ricky0123/vad-web/dist/vad.worklet.bundle.min.js",
          dest: "",
          rename: { stripBase: true },
        },
        {
          src: "node_modules/@ricky0123/vad-web/dist/*.onnx",
          dest: "",
          rename: { stripBase: true },
        },
        {
          src: "node_modules/onnxruntime-web/dist/*.wasm",
          dest: "",
          rename: { stripBase: true },
        },
      ],
    });
  });

  it("loads root .env backend values", () => {
    useEnvDirectory({ ".env": "API_HOST=127.0.0.3\nAPI_PORT=4101\nVITE_USE_BACKEND=true\n" });

    const config = resolveConfig({
      command: "serve",
      mode: "development",
      isSsrBuild: false,
      isPreview: false,
    });

    expect(config.server.proxy["/api"].target).toBe("http://127.0.0.3:4101");
  });

  it("applies Vite local and mode-specific precedence over root .env", () => {
    useEnvDirectory({
      ".env": "API_PORT=4101\nVITE_USE_BACKEND=true\n",
      ".env.local": "API_PORT=4102\n",
      ".env.development": "API_PORT=4103\n",
      ".env.development.local": "API_PORT=4104\n",
    });

    const config = resolveConfig({
      command: "serve",
      mode: "development",
      isSsrBuild: false,
      isPreview: false,
    });

    expect(config.server.proxy["/api"].target).toBe("http://127.0.0.1:4104");
  });

  it("keeps true shell env above Vite env files", () => {
    useEnvDirectory({
      ".env": "API_PORT=4101\nVITE_USE_BACKEND=true\n",
      ".env.local": "API_PORT=4102\n",
      ".env.development.local": "API_PORT=4104\n",
    });
    vi.stubEnv("API_PORT", "4105");

    const config = resolveConfig({
      command: "serve",
      mode: "development",
      isSsrBuild: false,
      isPreview: false,
    });

    expect(config.server.proxy["/api"].target).toBe("http://127.0.0.1:4105");
  });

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
    expect(config.define).toEqual({
      __JUNBAN_APP_VERSION__: JSON.stringify(packageMetadata.version),
    });
    expect(JSON.stringify(config.define)).not.toContain("local-tauri-secret");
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
