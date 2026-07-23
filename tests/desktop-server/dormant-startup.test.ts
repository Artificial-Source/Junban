import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isStandaloneMigrationEntrypoint } from "../../src/db/migrate.js";

describe("desktop-server packaged activation", () => {
  it("does not activate the migration CLI main block from a bundled server entry", () => {
    expect(
      isStandaloneMigrationEntrypoint(
        "file:///artifact/resources/desktop-server/server.mjs",
        "/artifact/resources/desktop-server/server.mjs",
      ),
    ).toBe(false);
    expect(
      isStandaloneMigrationEntrypoint(
        "file:///checkout/src/db/migrate.ts",
        "/checkout/src/db/migrate.ts",
      ),
    ).toBe(true);
  });

  it("activates one verified sidecar authority only through the packaged renderer gate", async () => {
    const [rust, runtime, ordinaryConfig, releaseConfig, main, helpers] = await Promise.all([
      readFile(path.resolve("src-tauri/src/desktop_sidecar.rs"), "utf8"),
      readFile(path.resolve("src-tauri/src/desktop_runtime.rs"), "utf8"),
      readFile(path.resolve("src-tauri/tauri.conf.json"), "utf8"),
      readFile(path.resolve("src-tauri/tauri.release.conf.json"), "utf8"),
      readFile(path.resolve("src/ui/main.tsx"), "utf8"),
      readFile(path.resolve("src/ui/api/helpers.ts"), "utf8"),
    ]);
    expect(rust).toContain('"JUNBAN_DESKTOP_SIDECAR", "1"');
    expect(rust).toContain("pub(crate) fn verify_desktop_artifact");
    expect(runtime).toContain("verify_desktop_artifact(app)?");
    expect(JSON.parse(ordinaryConfig).build.beforeBuildCommand).toBe(
      "node scripts/build-tauri-hook.mjs",
    );
    expect(JSON.parse(releaseConfig).build.beforeBuildCommand).toBe("");
    expect(JSON.parse(releaseConfig).build.beforeBundleCommand).toBe("");
    expect(main).toContain("await loadPackagedDesktopRuntimeConfig()");
    expect(main).toContain('await import("./start-application.js")');
    expect(helpers).toContain("if (isPackagedTauriRuntime()) return false");
  });
});
