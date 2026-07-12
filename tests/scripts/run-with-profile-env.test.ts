import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("repository command .env loading", () => {
  it("loads backend values from .env while preserving shell and profile precedence", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "junban-command-env-"));
    tempDirs.push(cwd);
    fs.writeFileSync(
      path.join(cwd, ".env"),
      [
        "API_TOKEN=from-file",
        "DB_PATH=./from-env.db",
        "MARKDOWN_PATH=./from-env-tasks",
        "API_SERVE_FRONTEND=true",
        "JUNBAN_MARKDOWN_PRIVATE=false",
        "JUNBAN_PROFILE=daily",
        "VITE_USE_BACKEND=true",
        "",
      ].join("\n"),
    );

    const launcher = path.resolve("scripts/run-with-profile.mjs");
    const result = spawnSync(
      process.execPath,
      [
        launcher,
        "dev",
        process.execPath,
        "-e",
        "process.stdout.write(JSON.stringify({API_TOKEN:process.env.API_TOKEN,DB_PATH:process.env.DB_PATH,MARKDOWN_PATH:process.env.MARKDOWN_PATH,API_SERVE_FRONTEND:process.env.API_SERVE_FRONTEND,JUNBAN_MARKDOWN_PRIVATE:process.env.JUNBAN_MARKDOWN_PRIVATE,JUNBAN_PROFILE:process.env.JUNBAN_PROFILE,VITE_USE_BACKEND:process.env.VITE_USE_BACKEND}))",
      ],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, API_TOKEN: "from-shell" },
      },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      API_TOKEN: "from-shell",
      DB_PATH: "./from-env.db",
      MARKDOWN_PATH: "./from-env-tasks",
      API_SERVE_FRONTEND: "true",
      JUNBAN_MARKDOWN_PRIVATE: "false",
      JUNBAN_PROFILE: "dev",
      VITE_USE_BACKEND: "true",
    });
  });
});
