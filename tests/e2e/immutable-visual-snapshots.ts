import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, type TestInfo } from "@playwright/test";

// The ratio is frozen by the authorities; the threshold follows the antialiasing convention.
export const SCREENSHOT_OPTS = { maxDiffPixelRatio: 0.01, threshold: 0.35 };

export type VisualScene = {
  id: string;
  file: string;
  bytes: number;
  sha256: string;
  maxDiffPixelRatio: number;
  viewport: { width: number; height: number; deviceScaleFactor: number };
};

type VisualManifest = {
  scenes: VisualScene[];
  policy: { maxDiffPixelRatio: number };
  environment: { clock: string };
};

export function readVisualManifest(authorityDir: string, expectedCount: number): VisualManifest {
  const file = join(authorityDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(file, "utf8")) as VisualManifest;
  // An empty manifest would register no tests, so its beforeAll would never run.
  if (manifest.scenes.length !== expectedCount) {
    throw new Error(`${file}: expected ${expectedCount} scenes, found ${manifest.scenes.length}`);
  }
  expect(manifest.policy.maxDiffPixelRatio, file).toBe(SCREENSHOT_OPTS.maxDiffPixelRatio);
  return manifest;
}

export function stageVisualSnapshots(
  testInfo: TestInfo,
  authorityDir: string,
  manifest: VisualManifest,
): void {
  const snapshots = new Map<string, VisualScene>();
  for (const scene of manifest.scenes) {
    // Keep the snapshot name a single, case-stable path component.
    expect(scene.id, "invalid snapshot scene ID").toMatch(/^[a-z0-9-]+$/);
    const destination = testInfo.snapshotPath(`${scene.id}.png`, { kind: "screenshot" });
    expect(snapshots.has(destination), `duplicate snapshot path: ${destination}`).toBe(false);
    snapshots.set(destination, scene);
  }

  for (const [destination, scene] of snapshots) {
    const bytes = readFileSync(join(authorityDir, scene.file));
    expect(bytes.byteLength, scene.file).toBe(scene.bytes);
    expect(createHash("sha256").update(bytes).digest("hex"), scene.file).toBe(scene.sha256);
    expect(scene.maxDiffPixelRatio, scene.file).toBe(SCREENSHOT_OPTS.maxDiffPixelRatio);

    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, bytes);
  }
}
