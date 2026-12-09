#!/usr/bin/env node
/**
 * Opt-in Phase 6 Wave 5 local-voice acceptance driver.
 *
 * Builds are expected beforehand (or pass --build). Never part of ordinary CI.
 *
 * Usage:
 *   node scripts/run-phase6-local-voice-acceptance.mjs
 *   node scripts/run-phase6-local-voice-acceptance.mjs --build
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scratch = mkdtempSync(path.join(tmpdir(), "junban-local-voice-"));
const playwrightOutput = path.join(scratch, "playwright");
const blockerPath = path.join(scratch, "blocker.json");
console.log(`Local-voice acceptance scratch: ${scratch}`);
const wantBuild = process.argv.includes("--build");

function run(command, args, env = {}) {
  console.log(`$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.error) console.error(result.error.message);
  return result.status ?? 1;
}

function writeBlocker(reason, extra = {}) {
  writeFileSync(
    blockerPath,
    `${JSON.stringify(
      {
        id: "phase-6-local-voice",
        version: 1,
        status: "blocked",
        reason,
        at: new Date().toISOString(),
        note: "Executable harness present; acceptance not claimed.",
        ...extra,
      },
      null,
      2,
    )}\n`,
    { flag: "wx" },
  );
  console.error(`Wrote blocker evidence: ${blockerPath}`);
}

if (wantBuild) {
  if (run("pnpm", ["build:qa"]) !== 0) {
    writeBlocker("pnpm build:qa failed");
    process.exit(1);
  }
  if (run("cargo", ["build", "--locked", "--release", "-p", "junban-server"]) !== 0) {
    writeBlocker("cargo release build failed");
    process.exit(1);
  }
}

const qaIndex = path.join(root, "target", "qa-web", "index.html");
const executable = process.platform === "win32" ? "junban-server.exe" : "junban-server";
const bin = path.join(root, "target", "release", executable);
if (!existsSync(qaIndex)) {
  writeBlocker("target/qa-web/index.html missing — run pnpm build:qa or pass --build");
  process.exit(1);
}
if (!existsSync(bin)) {
  writeBlocker("junban-server release binary missing — cargo build --release -p junban-server");
  process.exit(1);
}

const status = run(
  "pnpm",
  [
    "exec",
    "playwright",
    "test",
    "-c",
    "playwright.local-voice-acceptance.config.ts",
    "--output",
    playwrightOutput,
  ],
  { JUNBAN_LOCAL_VOICE_ACCEPTANCE: "1" },
);

function findReport(name) {
  if (!existsSync(playwrightOutput)) return undefined;
  const file = readdirSync(playwrightOutput, { recursive: true, withFileTypes: true }).find(
    (entry) => entry.isFile() && entry.name === name,
  );
  return file && path.join(file.parentPath, file.name);
}

const reportPath = findReport("acceptance.json");
if (status !== 0) {
  const detail = findReport("blocker.json") ?? reportPath;
  if (detail) {
    console.error(`Local-voice acceptance failed. Report: ${detail}`);
  } else {
    writeBlocker("Playwright acceptance did not produce a report", { exitStatus: status });
  }
  process.exit(status);
}

try {
  if (!reportPath || JSON.parse(readFileSync(reportPath, "utf8")).status !== "passed") {
    throw new Error("current run did not produce a passing acceptance report");
  }
} catch (error) {
  writeBlocker(error.message);
  process.exit(1);
}

console.log(`Local-voice acceptance passed. Report: ${reportPath}`);
