#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareTauriDesktopServer } from "./prepare-tauri-desktop-server.mjs";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../", import.meta.url));
const runNode = (entry, args = []) =>
  execFileSync(process.execPath, [require.resolve(entry), ...args], { cwd: root, stdio: "inherit" });

runNode("typescript/bin/tsc");
const viteCli = path.resolve(require.resolve("vite"), "../../../bin/vite.js");
execFileSync(process.execPath, [viteCli, "build"], { cwd: root, stdio: "inherit" });
execFileSync(process.execPath, [fileURLToPath(new URL("check-built-theme-css.mjs", import.meta.url))], {
  cwd: root,
  stdio: "inherit",
});
const result = await prepareTauriDesktopServer();
console.log(`Prepared verified Tauri desktop-server resources for ${result.target}`);
