import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = path.resolve(".");
const cliEntry = path.join(root, "dist-node", "cli", "index.js");
const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-cli-executable-"));
  temporaryRoots.push(directory);
  return directory;
}

function runCli(args: string[], rootDirectory: string, extraEnv: NodeJS.ProcessEnv = {}) {
  return spawnSync(process.execPath, [cliEntry, ...args], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      DB_PATH: path.join(rootDirectory, "junban.db"),
      XDG_STATE_HOME: path.join(rootDirectory, "state"),
      ...extraEnv,
    },
  });
}

function expectSingleJsonDocument(stdout: string): unknown {
  expect(stdout).not.toBe("");
  return JSON.parse(stdout);
}

beforeAll(() => {
  execFileSync(process.execPath, ["scripts/build-cli.mjs"], {
    cwd: root,
    stdio: "inherit",
  });
}, 60_000);

afterAll(() => {
  for (const rootDirectory of temporaryRoots.splice(0)) {
    fs.rmSync(rootDirectory, { recursive: true, force: true });
  }
});

describe("built CLI --json stdio contract", () => {
  it("emits one JSON result on stdout for add, list, done, edit, and delete", () => {
    const rootDirectory = temporaryRoot();

    const add = runCli(["add", "wash car", "--json"], rootDirectory);
    expect(add.status, add.stderr).toBe(0);
    expect(expectSingleJsonDocument(add.stdout)).toMatchObject({ title: "wash car" });
    expect(add.stderr).toContain('"module":"bootstrap"');

    const list = runCli(["list", "--json"], rootDirectory);
    expect(list.status, list.stderr).toBe(0);
    const listed = expectSingleJsonDocument(list.stdout);
    expect(listed).toEqual(
      expect.arrayContaining([expect.objectContaining({ title: "wash car" })]),
    );
    const taskId = (listed as Array<{ id: string }>)[0].id;

    const done = runCli(["done", taskId, "--json"], rootDirectory);
    expect(done.status, done.stderr).toBe(0);
    expect(expectSingleJsonDocument(done.stdout)).toMatchObject({
      id: taskId,
      status: "completed",
    });

    const edit = runCli(["edit", taskId, "--title", "washed car", "--json"], rootDirectory);
    expect(edit.status, edit.stderr).toBe(0);
    expect(expectSingleJsonDocument(edit.stdout)).toMatchObject({
      id: taskId,
      title: "washed car",
    });

    const deleted = runCli(["delete", taskId, "--json"], rootDirectory);
    expect(deleted.status, deleted.stderr).toBe(0);
    expect(expectSingleJsonDocument(deleted.stdout)).toMatchObject({
      deleted: true,
      id: taskId,
      title: "washed car",
    });
  }, 30_000);

  it("emits one typed JSON error on stdout for validation, lookup, execution, and bootstrap failures", () => {
    const rootDirectory = temporaryRoot();

    const invalidEdit = runCli(
      ["edit", "missing", "--priority", "urgent", "--json"],
      rootDirectory,
    );
    expect(invalidEdit.status).not.toBe(0);
    expect(expectSingleJsonDocument(invalidEdit.stdout)).toEqual({
      error: "Priority must be an integer from 1 to 4.",
      code: "VALIDATION_ERROR",
    });
    expect(invalidEdit.stderr).toContain('"module":"bootstrap"');

    const missingProject = runCli(["list", "--project", "missing", "--json"], rootDirectory);
    expect(missingProject.status).not.toBe(0);
    expect(expectSingleJsonDocument(missingProject.stdout)).toEqual({
      error: "Project not found.",
      code: "NOT_FOUND",
    });
    expect(missingProject.stderr).toContain('"module":"bootstrap"');

    const missingTask = runCli(["done", "missing", "--json"], rootDirectory);
    expect(missingTask.status).not.toBe(0);
    expect(expectSingleJsonDocument(missingTask.stdout)).toEqual({
      error: "Task not found.",
      code: "NOT_FOUND",
    });
    expect(missingTask.stderr).toContain('"module":"bootstrap"');

    const invalidStorageRoot = temporaryRoot();
    const bootstrapFailure = runCli(["list", "--json"], invalidStorageRoot, {
      DB_PATH: invalidStorageRoot,
    });
    expect(bootstrapFailure.status).not.toBe(0);
    expect(expectSingleJsonDocument(bootstrapFailure.stdout)).toMatchObject({
      error: expect.any(String),
      code: expect.any(String),
    });
    expect(bootstrapFailure.stderr).toContain('"module":"bootstrap"');
  }, 30_000);

  it("keeps help and version on human stdout even when --json is present", () => {
    const rootDirectory = temporaryRoot();

    const help = runCli(["--help", "--json"], rootDirectory);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("Usage: junban");
    expect(() => JSON.parse(help.stdout)).toThrow();

    const version = runCli(["--version", "--json"], rootDirectory);
    expect(version.status, version.stderr).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  }, 30_000);
});
