#!/usr/bin/env tsx
import fs from "node:fs";
import path from "node:path";

const VERSION = process.argv[2];
if (!VERSION || !/^\d+\.\d+\.\d+$/.test(VERSION)) {
  console.error("Usage: pnpm release:prepare <version>");
  process.exit(1);
}

const root = process.cwd();

function replaceOrThrow(
  source: string,
  pattern: RegExp,
  replacement: string,
  label: string,
): string {
  if (!pattern.test(source)) {
    throw new Error(`Failed to update ${label}: expected version pattern not found`);
  }
  return source.replace(pattern, replacement);
}

// package.json
const pkgPath = path.join(root, "package.json");
const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8"));
pkg.version = VERSION;
fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");

// tauri.conf.json
const tauriPath = path.join(root, "src-tauri", "tauri.conf.json");
const tauri = JSON.parse(fs.readFileSync(tauriPath, "utf-8"));
tauri.version = VERSION;
fs.writeFileSync(tauriPath, JSON.stringify(tauri, null, 2) + "\n");

// src/config/defaults.ts
const defaultsPath = path.join(root, "src", "config", "defaults.ts");
let defaults = fs.readFileSync(defaultsPath, "utf-8");
defaults = replaceOrThrow(
  defaults,
  /export const APP_VERSION = ".*";/,
  `export const APP_VERSION = "${VERSION}";`,
  "src/config/defaults.ts",
);
fs.writeFileSync(defaultsPath, defaults);

// Cargo.toml
const cargoPath = path.join(root, "src-tauri", "Cargo.toml");
let cargo = fs.readFileSync(cargoPath, "utf-8");
cargo = replaceOrThrow(
  cargo,
  /^(\[package\][\s\S]*?^version = ")[^"]+(")$/m,
  `$1${VERSION}$2`,
  "src-tauri/Cargo.toml",
);
fs.writeFileSync(cargoPath, cargo);

// Cargo.lock
const cargoLockPath = path.join(root, "src-tauri", "Cargo.lock");
let cargoLock = fs.readFileSync(cargoLockPath, "utf-8");
cargoLock = replaceOrThrow(
  cargoLock,
  /(\[\[package\]\]\nname = "asf-junban"\nversion = ")[^"]+("\n)/,
  `$1${VERSION}$2`,
  "src-tauri/Cargo.lock",
);
fs.writeFileSync(cargoLockPath, cargoLock);

// install.sh
const installPath = path.join(root, "install.sh");
let install = fs.readFileSync(installPath, "utf-8");
install = replaceOrThrow(install, /^VERSION=".*"$/m, `VERSION="${VERSION}"`, "install.sh");
fs.writeFileSync(installPath, install);

// src/mcp/server.ts
const mcpServerPath = path.join(root, "src", "mcp", "server.ts");
let mcpServer = fs.readFileSync(mcpServerPath, "utf-8");
mcpServer = replaceOrThrow(
  mcpServer,
  /(new McpServer\(\{[\s\S]*?^\s+version: ")[^"]+(")/m,
  `$1${VERSION}$2`,
  "src/mcp/server.ts",
);
fs.writeFileSync(mcpServerPath, mcpServer);

// sources.json
const sourcesPath = path.join(root, "sources.json");
const sources = JSON.parse(fs.readFileSync(sourcesPath, "utf-8"));
sources.lastUpdated = new Date().toISOString().split("T")[0];
for (const p of sources.plugins) {
  p.minJunbanVersion = VERSION;
}
fs.writeFileSync(sourcesPath, JSON.stringify(sources, null, 2) + "\n");

console.log(`Updated release version references to ${VERSION}`);
