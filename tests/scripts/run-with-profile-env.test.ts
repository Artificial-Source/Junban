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

  it("loads the Vite env stack for a coordinated backend with shell precedence", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "junban-coordinated-backend-env-"));
    tempDirs.push(cwd);
    fs.writeFileSync(path.join(cwd, ".env"), "API_PORT=4101\nAPI_TOKEN=root-secret\n");
    fs.writeFileSync(path.join(cwd, ".env.local"), "API_PORT=4102\nAPI_TOKEN=local-secret\n");
    fs.writeFileSync(path.join(cwd, ".env.development.local"), "API_PORT=4103\n");

    const launcher = path.resolve("scripts/run-with-profile.mjs");
    const shellEnv = { ...process.env, API_TOKEN: "shell-secret" };
    delete shellEnv.API_PORT;
    const result = spawnSync(
      process.execPath,
      [
        launcher,
        "dev",
        "--vite-env",
        "development",
        process.execPath,
        "-e",
        "process.stdout.write(JSON.stringify({API_PORT:process.env.API_PORT,API_TOKEN:process.env.API_TOKEN,JUNBAN_PROFILE:process.env.JUNBAN_PROFILE}))",
      ],
      {
        cwd,
        encoding: "utf8",
        env: shellEnv,
      },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      API_PORT: "4103",
      API_TOKEN: "shell-secret",
      JUNBAN_PROFILE: "dev",
    });
  });

  it("does not promote root .env values into a Vite child process", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "junban-vite-command-env-"));
    tempDirs.push(cwd);
    fs.writeFileSync(
      path.join(cwd, ".env"),
      "API_PORT=4101\nVITE_API_URL=https://root.example/api\n",
    );

    const fakeVite = path.join(cwd, process.platform === "win32" ? "vite.cmd" : "vite");
    if (process.platform === "win32") {
      fs.writeFileSync(
        fakeVite,
        `@"${process.execPath}" -e "process.stdout.write(JSON.stringify({API_PORT:process.env.API_PORT,VITE_API_URL:process.env.VITE_API_URL,JUNBAN_PROFILE:process.env.JUNBAN_PROFILE}))"`,
      );
    } else {
      fs.writeFileSync(
        fakeVite,
        `#!${process.execPath}\nprocess.stdout.write(JSON.stringify({API_PORT:process.env.API_PORT,VITE_API_URL:process.env.VITE_API_URL,JUNBAN_PROFILE:process.env.JUNBAN_PROFILE}));\n`,
        { mode: 0o755 },
      );
    }

    const launcher = path.resolve("scripts/run-with-profile.mjs");
    const childEnv = { ...process.env };
    delete childEnv.API_PORT;
    delete childEnv.VITE_API_URL;
    const result = spawnSync(process.execPath, [launcher, "dev", fakeVite], {
      cwd,
      encoding: "utf8",
      env: childEnv,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ JUNBAN_PROFILE: "dev" });
  });

  it("preserves true shell values for Vite children", () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "junban-vite-shell-env-"));
    tempDirs.push(cwd);
    fs.writeFileSync(path.join(cwd, ".env"), "VITE_API_URL=https://root.example/api\n");

    const fakeVite = path.join(cwd, process.platform === "win32" ? "vite.cmd" : "vite");
    if (process.platform === "win32") {
      fs.writeFileSync(
        fakeVite,
        `@"${process.execPath}" -e "process.stdout.write(process.env.VITE_API_URL)"`,
      );
    } else {
      fs.writeFileSync(
        fakeVite,
        `#!${process.execPath}\nprocess.stdout.write(process.env.VITE_API_URL);\n`,
        { mode: 0o755 },
      );
    }

    const launcher = path.resolve("scripts/run-with-profile.mjs");
    const result = spawnSync(process.execPath, [launcher, "dev", fakeVite], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, VITE_API_URL: "https://shell.example/api" },
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("https://shell.example/api");
  });
});
