import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const ROOT = process.cwd();

async function workflow(name: string): Promise<any> {
  return parse(await readFile(path.join(ROOT, ".github", "workflows", name), "utf8"));
}

function step(job: any, name: string): any {
  const match = job.steps.find((candidate: any) => candidate.name === name);
  expect(match, `missing workflow step: ${name}`).toBeDefined();
  return match;
}

function serializedSteps(job: any): string {
  return job.steps.map((candidate: any) => JSON.stringify(candidate)).join("\n");
}

describe("macOS and release workflow gates", () => {
  it("builds macOS app bundles only and assembles the exact DMG before verification", async () => {
    const release = await workflow("release.yml");
    const build = release.jobs["build-desktop-unsigned"];
    const macBuild = step(build, "Compile unsigned macOS app with hooks disabled");
    const dmgAssembly = step(build, "Assemble exact unsigned macOS DMG");
    const nonMacBuild = step(
      build,
      "Compile and bundle unsigned non-macOS desktop artifacts with hooks disabled",
    );
    const finalVerification = step(build, "Verify final target-native desktop package resources");

    expect(macBuild.if).toBe("startsWith(matrix.artifact, 'macos-')");
    expect(macBuild.run).toContain("pnpm exec tauri build --ci --no-sign");
    expect(macBuild.run).toContain("--bundles app");
    expect(macBuild.run).not.toMatch(/--bundles\s+(?:dmg|all)/);
    expect(dmgAssembly.if).toBe("startsWith(matrix.artifact, 'macos-')");
    expect(dmgAssembly["timeout-minutes"]).toBe(5);
    expect(dmgAssembly.run).toContain("node scripts/assemble-macos-dmg.mjs");
    expect(dmgAssembly.run).toContain('--app "$BUNDLE/macos/Junban.app"');
    expect(dmgAssembly.run).toContain('--output "$BUNDLE/dmg/Junban_${VERSION}_${ARCH}.dmg"');
    expect(nonMacBuild.run).not.toContain("--bundles app");
    expect(build.steps.indexOf(macBuild)).toBeLessThan(build.steps.indexOf(dmgAssembly));
    expect(build.steps.indexOf(dmgAssembly)).toBeLessThan(build.steps.indexOf(finalVerification));

    const releaseConfig = JSON.parse(
      await readFile(path.join(ROOT, "src-tauri", "tauri.release.conf.json"), "utf8"),
    );
    expect(releaseConfig.bundle.createUpdaterArtifacts).toBe(true);
  });

  it("fans source verification and secretless builds out after lightweight metadata verification", async () => {
    const release = await workflow("release.yml");
    const verifyRelease = release.jobs["verify-release"];
    const verifySource = release.jobs["verify-source"];

    expect(verifyRelease.needs).toBe("controller-preflight");
    expect(serializedSteps(verifyRelease)).not.toMatch(
      /pnpm install|playwright install|pnpm check:ci|cargo-audit|check-rust-audit/,
    );
    expect(verifySource.needs).toBe("verify-release");
    expect(serializedSteps(verifySource)).toMatch(/pnpm install --frozen-lockfile/);
    expect(serializedSteps(verifySource)).toMatch(/playwright install --with-deps chromium/);
    expect(serializedSteps(verifySource)).toMatch(/pnpm check:ci/);
    expect(serializedSteps(verifySource)).toMatch(/cargo-audit --version 0\.22\.2 --locked/);
    expect(serializedSteps(verifySource)).toMatch(/check-rust-audit\.mjs/);

    expect(release.jobs["build-cli"].needs).toBe("verify-release");
    expect(release.jobs["build-desktop-unsigned"].needs).toBe("verify-release");
    expect(release.jobs["sign-desktop"].needs).toEqual([
      "verify-release",
      "verify-source",
      "build-desktop-unsigned",
    ]);
  });

  it("runs a pinned secretless Intel DMG proof before tags and inspects a read-only mount", async () => {
    const smoke = await workflow("macos-dmg-smoke.yml");
    expect(Object.keys(smoke.on).sort()).toEqual(["pull_request", "push", "workflow_dispatch"]);
    expect(smoke.on.push.branches).toEqual(["developer"]);
    expect(smoke.on.pull_request.branches).toEqual(["developer"]);
    expect(smoke.permissions).toEqual({});

    const job = smoke.jobs["macos-dmg-smoke"];
    expect(job.name).toBe("macOS Intel DMG Assembly Smoke");
    expect(job["runs-on"]).toBe("macos-15-intel");
    expect(job.permissions).toEqual({ contents: "read" });
    const source = serializedSteps(job);
    expect(source).toContain("actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1");
    expect(source).toContain("actions/setup-node@820762786026740c76f36085b0efc47a31fe5020");
    expect(source).toContain('"node-version":"22.22.2"');
    expect(source).not.toMatch(/pnpm|\$\{\{ secrets\./);

    const smokeStep = step(job, "Assemble, verify, mount, and inspect a real DMG");
    expect(smokeStep["timeout-minutes"]).toBe(5);
    const smokeRun = smokeStep.run;
    expect(smokeRun).toContain("node scripts/assemble-macos-dmg.mjs");
    expect(smokeRun).toContain("/usr/bin/hdiutil verify");
    expect(smokeRun).toContain("-readonly -nobrowse -mountpoint");
    expect(smokeRun).toContain('test -d "$MOUNT_POINT/Junban.app"');
    expect(smokeRun).toContain('test -L "$MOUNT_POINT/Applications"');
    expect(smokeRun).toContain('= "/Applications"');
    expect(smokeRun).toContain("/usr/bin/hdiutil detach");
  });
});
