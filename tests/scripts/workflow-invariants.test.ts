import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHECKER = path.join(ROOT, "scripts/check-workflow-pins.mjs");
const temporaryDirectories: string[] = [];

function workflowFixture(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-workflow-invariants-"));
  temporaryDirectories.push(directory);
  fs.mkdirSync(path.join(directory, ".github", "workflows"), { recursive: true });
  fs.mkdirSync(path.join(directory, "src-tauri"), { recursive: true });
  for (const name of ["ci.yml", "release.yml"]) {
    fs.copyFileSync(
      path.join(ROOT, ".github", "workflows", name),
      path.join(directory, ".github", "workflows", name),
    );
  }
  fs.copyFileSync(
    path.join(ROOT, "src-tauri", "tauri.release.conf.json"),
    path.join(directory, "src-tauri", "tauri.release.conf.json"),
  );
  return directory;
}

function mutateRelease(directory: string, from: string, to: string): void {
  const file = path.join(directory, ".github", "workflows", "release.yml");
  const workflow = fs.readFileSync(file, "utf8");
  expect(workflow).toContain(from);
  fs.writeFileSync(file, workflow.replace(from, to));
}

function runChecker(directory: string) {
  return spawnSync(process.execPath, [CHECKER], { cwd: directory, encoding: "utf8" });
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("privileged release workflow invariants", () => {
  it("accepts the checked-in release trust boundaries", () => {
    const result = runChecker(workflowFixture());
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("rejects removal of the updater wrong-key failure invariant", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "Updater signature unexpectedly verified with the fixed wrong key",
      "Updater mismatch was ignored",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("wrong-key failure invariant");
  });

  it("rejects provenance verification against candidate copies", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "const remotePath = path.join(approvedAssets, name);",
      "const remotePath = path.join(candidateAssets, name);",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("actual re-downloaded remote assets");
  });

  it("rejects an unrelated step between protected verification and publication", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "      # One step and no checkout: there is no privileged gap between final remote verification and publication.\n",
      "      - run: echo unrelated-privileged-gap\n",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("exactly one step");
    expect(result.stderr).toContain("must not add a separate shell step");
  });

  it("rejects removal of the immutable-release activation guard", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "process.env.IMMUTABLE_RELEASES_ENABLED !== 'true'",
      "process.env.IMMUTABLE_RELEASES_ENABLED === 'false'",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("fail closed unless immutable releases are affirmed");
  });

  it("rejects removal of the release-access activation guard", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "process.env.RELEASE_ACCESS_REVIEWED !== 'true'",
      "process.env.RELEASE_ACCESS_REVIEWED === 'false'",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("fail closed unless release access restriction is affirmed");
  });

  it("rejects a source checkout in the write-token staging job", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "      # No checkout: a write-token job must never execute tag-controlled repository code.\n",
      "      - uses: actions/checkout@9c091bb21b7c1c1d1991bb908d89e4e9dddfe3e0 # v7.0.0\n",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("staging write-token job must not checkout repository code");
  });
});
