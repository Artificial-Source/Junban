import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { activeRustTarget } from "../../scripts/prepare-tauri-desktop-server.mjs";

const root = process.cwd();

describe("Tauri desktop-server preparation", () => {
  it("derives the active Rust target without silently substituting the host", () => {
    expect(
      activeRustTarget("aarch64-apple-darwin", {
        TAURI_ENV_TARGET_TRIPLE: "x86_64-pc-windows-msvc",
      }),
    ).toBe("aarch64-apple-darwin");
    expect(
      activeRustTarget(undefined, {
        TAURI_ENV_TARGET_TRIPLE: "x86_64-pc-windows-msvc",
        CARGO_BUILD_TARGET: "x86_64-unknown-linux-gnu",
      }),
    ).toBe("x86_64-pc-windows-msvc");
    expect(activeRustTarget(undefined, { CARGO_BUILD_TARGET: "aarch64-apple-darwin" })).toBe(
      "aarch64-apple-darwin",
    );
  });

  it("requires verified sidecar preparation in ordinary builds and explicit release steps", async () => {
    const ordinary = JSON.parse(
      await readFile(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"),
    ) as {
      build: { beforeBuildCommand: string; beforeBundleCommand: string };
      bundle: { resources: string[] };
    };
    const release = JSON.parse(
      await readFile(path.join(root, "src-tauri", "tauri.release.conf.json"), "utf8"),
    ) as { build: { beforeBuildCommand: string; beforeBundleCommand: string } };
    expect(ordinary.build.beforeBuildCommand).toBe("node scripts/build-tauri-hook.mjs");
    expect(ordinary.build.beforeBundleCommand).toBe("node scripts/verify-tauri-desktop-server.mjs");
    expect(release.build.beforeBuildCommand).toBe("");
    expect(release.build.beforeBundleCommand).toBe("");
    expect(ordinary.bundle.resources).toContain("resources/desktop-server/");
    const releaseWorkflow = await readFile(
      path.join(root, ".github/workflows/release.yml"),
      "utf8",
    );
    expect(releaseWorkflow).toContain("pnpm prepare:tauri-desktop-server --target");
    expect(releaseWorkflow).toContain("pnpm verify:tauri-sidecar");
    expect(releaseWorkflow).toContain("pnpm test:unified-desktop-runtime");
    expect(releaseWorkflow).toContain("pnpm test:packaged-runtime");
    expect(releaseWorkflow).toContain("pnpm verify:tauri-bundle-resources");
    expect(releaseWorkflow).toContain('--target "${{ matrix.rust_target }}"');
    expect(releaseWorkflow).toContain("windows-11-arm");

    const buildScript = await readFile(path.join(root, "src-tauri", "build.rs"), "utf8");
    expect(buildScript).toContain('env::var("PROFILE").as_deref() == Ok("release")');
    expect(buildScript).toContain("verify_desktop_artifact()");
    expect(buildScript).toContain("const DESKTOP_PROTOCOL: u64 = 2;");
    expect(buildScript).toContain("manifest.target != target");
    expect(buildScript).toContain("sha256(&absolute)? != entry.sha256");

    const checksumFunction = buildScript.match(
      /fn sha256\(path: &Path\) -> Result<String, String> \{[\s\S]*?\n\}/,
    )?.[0];
    expect(checksumFunction).toBeDefined();
    expect(checksumFunction).toContain("let mut buffer = vec![0_u8; 1024 * 1024];");
    expect(checksumFunction).not.toMatch(
      /let\s+mut\s+buffer\s*=\s*\[0_u8;\s*1024\s*\*\s*1024\s*\];/,
    );
  });
});
