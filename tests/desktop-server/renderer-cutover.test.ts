import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function normalizeSourceNewlines(source: string): string {
  return source.replace(/\r\n?/g, "\n");
}

function staticSpecifiers(source: string): string[] {
  return [
    ...source.matchAll(/(?:^|\n)\s*import(?:\s+type)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["'];?/g),
  ].map((match) => match[1]);
}

async function collectStaticGraph(entry: string, seen = new Set<string>()): Promise<Set<string>> {
  const absolute = path.resolve(ROOT, entry);
  if (seen.has(absolute)) return seen;
  seen.add(absolute);
  const source = await readFile(absolute, "utf8");
  for (const specifier of staticSpecifiers(source)) {
    if (!specifier.startsWith(".")) continue;
    const withoutSuffix = specifier.replace(/\.js$/, "");
    const base = path.resolve(path.dirname(absolute), withoutSuffix);
    const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")];
    let resolved: string | undefined;
    for (const candidate of candidates) {
      try {
        await access(candidate);
        resolved = candidate;
        break;
      } catch {
        // Try the next TypeScript source candidate; CSS and assets are not modules.
      }
    }
    if (resolved) await collectStaticGraph(path.relative(ROOT, resolved), seen);
  }
  return seen;
}

describe("packaged renderer authority gate", () => {
  it("keeps the main static graph tiny and storage-free before native readiness", async () => {
    const graph = await collectStaticGraph("src/ui/main.tsx");
    const relative = [...graph].map((file) => path.relative(ROOT, file).replaceAll("\\", "/"));
    expect(relative).toEqual(["src/ui/main.tsx", "src/ui/desktop-runtime-config.ts"]);
    const source = await readFile(path.join(ROOT, "src/ui/main.tsx"), "utf8");
    expect(source).toContain('await import("./start-application.js")');
    for (const forbidden of ["helpers", "direct-services", "bootstrap-web", "storage"]) {
      expect(relative.some((file) => file.includes(forbidden))).toBe(false);
    }
  });

  it("admits packaged Quick Capture before importing its graph or initializing API modules", async () => {
    const main = await readFile(path.join(ROOT, "src/ui/main.tsx"), "utf8");
    const graph = await collectStaticGraph("src/ui/start-quick-capture.tsx");
    const relative = [...graph].map((file) => path.relative(ROOT, file).replaceAll("\\", "/"));
    const packagedGate = main.indexOf("if (!packagedDesktop)");
    const quickAdmission = main.indexOf(
      "await loadPackagedQuickCaptureRuntimeConfig()",
      packagedGate,
    );
    const quickImport = main.indexOf("await startQuickCaptureGraph()", quickAdmission);
    expect(packagedGate).toBeGreaterThan(-1);
    expect(quickAdmission).toBeGreaterThan(packagedGate);
    expect(quickImport).toBeGreaterThan(quickAdmission);
    expect(main).toContain("renderQuickCaptureDesktopFailure()");
    expect(main).toContain("Open the main Junban window to review startup recovery");
    expect(relative).toContain("src/ui/views/QuickCapture.tsx");
    for (const forbidden of [
      "src/ui/desktop-runtime-config.ts",
      "src/ui/api/helpers.ts",
      "src/ui/api/direct-services.ts",
      "src/bootstrap-web.ts",
      "src/db/persistence.ts",
    ]) {
      expect(relative).not.toContain(forbidden);
    }
  });

  it("grants Quick Capture only the read-only runtime config command", async () => {
    const capability = JSON.parse(
      await readFile(path.join(ROOT, "src-tauri/capabilities/quick-capture.json"), "utf8"),
    ) as { windows: string[]; permissions: string[] };
    expect(capability.windows).toEqual(["quick-capture"]);
    expect(capability.permissions).toContain("allow-desktop-runtime-connection-config");
    expect(capability.permissions).not.toContain("allow-desktop-runtime-config");
    expect(capability.permissions).not.toContain("allow-desktop-runtime-retry");
    expect(capability.permissions).not.toContain("allow-desktop-runtime-set-port");
    expect(capability.permissions).not.toContain("allow-desktop-runtime-set-hosted-access");
    expect(capability.permissions).not.toContain("allow-desktop-runtime-rotate-token");
    expect(capability.permissions).not.toContain("allow-desktop-restore-pre-cutover-backup");
    expect(capability.permissions).not.toContain("allow-desktop-runtime-request-restart");

    const rust = normalizeSourceNewlines(
      await readFile(path.join(ROOT, "src-tauri/src/desktop_runtime.rs"), "utf8"),
    );
    const mainConfigStart = rust.indexOf("pub(crate) fn desktop_runtime_config(");
    const mainConfigCommand = rust.slice(
      mainConfigStart,
      rust.indexOf("\n}\n", mainConfigStart) + 3,
    );
    expect(mainConfigCommand).toContain("require_main_window(&window)?");

    const configCommand = rust.slice(
      rust.indexOf("pub(crate) fn desktop_runtime_connection_config("),
      rust.indexOf("pub(crate) fn desktop_runtime_retry("),
    );
    expect(configCommand).toContain("require_quick_capture_window(&window)?");
    for (const mutatingCommand of [
      "desktop_runtime_retry",
      "desktop_runtime_set_port",
      "desktop_runtime_set_hosted_access",
      "desktop_runtime_rotate_token",
      "desktop_restore_pre_cutover_backup",
    ]) {
      const start = rust.indexOf(`pub(crate) fn ${mutatingCommand}(`);
      const body = rust.slice(start, rust.indexOf("\n}\n", start) + 3);
      expect(body).toContain("require_main_window(&window)?");
      expect(body).not.toContain("require_quick_capture_window");
    }
  });

  it("installs a storage-free native lifecycle bridge before admission and preserves application startup work", async () => {
    const main = await readFile(path.join(ROOT, "src/ui/main.tsx"), "utf8");
    const lifecycle = await readFile(path.join(ROOT, "src/ui/native-lifecycle.ts"), "utf8");
    const start = await readFile(path.join(ROOT, "src/ui/start-application.tsx"), "utf8");
    expect(main).toContain('await import("./native-lifecycle.js")');
    expect(main.indexOf("await installMainNativeLifecycle()")).toBeLessThan(
      main.indexOf("await loadPackagedDesktopRuntimeConfig()"),
    );
    expect(lifecycle).not.toContain('from "./api/helpers.js"');
    expect(lifecycle).not.toContain('from "./api/direct-services.js"');
    expect(start).toContain('import "./themes/manager.js"');
    expect(start).toContain("installGlobalErrorHandlers()");
    expect(start).toContain('beginNamedPerfSpan("junban:startup")');
    expect(start).not.toContain("installNativeLifecycleEarly()");
  });
});
