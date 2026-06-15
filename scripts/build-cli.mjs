#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { chmod, cp, readFile, rm } from "node:fs/promises";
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

const cliContents = await readFile(cliEntry, "utf8");
if (!cliContents.startsWith("#!/usr/bin/env node")) {
  throw new Error(`${path.relative(root, cliEntry)} is missing the Node shebang`);
}

if (process.platform !== "win32") {
  await chmod(cliEntry, 0o755);
}

console.log(`Built CLI package files in ${path.relative(root, distDir)}`);
