#!/usr/bin/env node
import { spawn } from "node:child_process";
import { chmod, lstat, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DITTO = "/usr/bin/ditto";
const HDIUTIL = "/usr/bin/hdiutil";
const OUTPUT_PATTERN = /^Junban_\d+\.\d+\.\d+_(?:x64|aarch64)\.dmg$/;

function runVisibleCommand(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `${command} failed${signal ? ` with signal ${signal}` : ` with exit code ${code}`}`,
        ),
      );
    });
  });
}

async function assertAppDirectory(app) {
  if (path.basename(app) !== "Junban.app") {
    throw new Error("--app must name exactly Junban.app");
  }

  let stat;
  try {
    stat = await lstat(app);
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error(`Junban.app does not exist: ${app}`);
    throw error;
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Junban.app must be a real non-symlink directory: ${app}`);
  }
}

async function assertSafeExistingOutput(output) {
  try {
    const stat = await lstat(output);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      throw new Error(`Existing DMG output must be a regular non-symlink file: ${output}`);
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function assertNonemptyOutput(output) {
  let stat;
  try {
    stat = await lstat(output);
  } catch (error) {
    if (error?.code === "ENOENT")
      throw new Error(`hdiutil did not create the DMG output: ${output}`);
    throw error;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) {
    throw new Error(`DMG output must be a nonempty regular file: ${output}`);
  }
}

export async function assembleMacosDmg(
  { app, output },
  { platform = process.platform, runCommand = runVisibleCommand } = {},
) {
  if (platform !== "darwin") throw new Error("macOS DMG assembly requires Darwin");
  if (typeof app !== "string" || app.length === 0) throw new Error("--app is required");
  if (typeof output !== "string" || output.length === 0) throw new Error("--output is required");

  const resolvedApp = path.resolve(app);
  const resolvedOutput = path.resolve(output);
  if (!OUTPUT_PATTERN.test(path.basename(resolvedOutput))) {
    throw new Error("--output basename must have the form Junban_X.Y.Z_(x64|aarch64).dmg");
  }

  await assertAppDirectory(resolvedApp);
  await assertSafeExistingOutput(resolvedOutput);
  // Never let a stale previous image satisfy post-command output validation.
  await rm(resolvedOutput, { force: true });

  let temporaryRoot;
  try {
    temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "junban-macos-dmg-"));
    await chmod(temporaryRoot, 0o700);
    await runCommand(DITTO, [resolvedApp, path.join(temporaryRoot, "Junban.app")]);
    await symlink("/Applications", path.join(temporaryRoot, "Applications"));
    await runCommand(HDIUTIL, [
      "create",
      "-volname",
      "Junban",
      "-srcfolder",
      temporaryRoot,
      "-ov",
      "-format",
      "UDZO",
      resolvedOutput,
    ]);
    await assertNonemptyOutput(resolvedOutput);
  } finally {
    if (temporaryRoot) await rm(temporaryRoot, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index];
    const value = argv[index + 1];
    if ((flag !== "--app" && flag !== "--output") || !value || value.startsWith("--")) {
      throw new Error("Usage: assemble-macos-dmg.mjs --app <Junban.app> --output <release.dmg>");
    }
    const key = flag.slice(2);
    if (Object.hasOwn(parsed, key)) throw new Error(`Duplicate ${flag}`);
    parsed[key] = value;
  }
  if (argv.length !== 4 || !parsed.app || !parsed.output) {
    throw new Error("Usage: assemble-macos-dmg.mjs --app <Junban.app> --output <release.dmg>");
  }
  return parsed;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  assembleMacosDmg(parseCliArgs(process.argv.slice(2))).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
