#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { build } from "esbuild";
import { chmod, cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const distDir = path.join(root, "dist-node");
const cliEntry = path.join(distDir, "cli", "index.js");
const tscBin = path.join(root, "node_modules", "typescript", "bin", "tsc");

await rm(distDir, { recursive: true, force: true });

execFileSync(process.execPath, [tscBin, "-p", "tsconfig.cli.json"], {
  cwd: root,
  stdio: "inherit",
});

await cp(path.join(root, "src", "db", "migrations"), path.join(distDir, "db", "migrations"), {
  recursive: true,
});

// Bundle only first-party built-ins that can contribute ToolRegistry tools.
// Authoritative signal: exact `ai:tools` permission in the source manifest.
// Same Node 22 ESM approach as build-desktop-server.mjs, but scoped to agent tools.
const builtinSource = path.join(root, "src", "plugins", "builtin");
const builtinEntries = await readdir(builtinSource, { withFileTypes: true });
const bundledPluginIds = [];
for (const entry of builtinEntries.sort((left, right) => left.name.localeCompare(right.name))) {
  if (!entry.isDirectory()) continue;
  const sourceDirectory = path.join(builtinSource, entry.name);
  const manifestPath = path.join(sourceDirectory, "manifest.json");
  const entryPath = path.join(sourceDirectory, "index.ts");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const permissions = manifest.permissions;
  if (!Array.isArray(permissions) || !permissions.includes("ai:tools")) {
    continue;
  }

  const destination = path.join(distDir, "plugins", "builtin", entry.name);
  await mkdir(destination, { recursive: true });

  const packagedManifest = { ...manifest, main: "index.mjs" };
  await writeFile(
    path.join(destination, "manifest.json"),
    `${JSON.stringify(packagedManifest, null, 2)}\n`,
  );

  await build({
    entryPoints: [entryPath],
    outfile: path.join(destination, "index.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["better-sqlite3"],
    loader: { ".sql": "text", ".wasm": "binary", ".tsx": "tsx", ".ts": "ts" },
    logLevel: "warning",
  });
  bundledPluginIds.push(entry.name);
}

if (bundledPluginIds.length === 0) {
  // Keep the plugins/builtin directory absent rather than empty when no tool plugins exist.
  console.log("No first-party ai:tools built-in plugins to bundle for CLI");
} else {
  console.log(
    `Bundled CLI tool plugins: ${bundledPluginIds.join(", ")}`,
  );
}

const cliContents = await readFile(cliEntry, "utf8");
if (!cliContents.startsWith("#!/usr/bin/env node")) {
  throw new Error(`${path.relative(root, cliEntry)} is missing the Node shebang`);
}

if (process.platform !== "win32") {
  await chmod(cliEntry, 0o755);
}

console.log(`Built CLI package files in ${path.relative(root, distDir)}`);
