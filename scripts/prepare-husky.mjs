import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const huskyBin = path.join(
  rootDir,
  "node_modules",
  ".bin",
  process.platform === "win32" ? "husky.cmd" : "husky",
);

if (!fs.existsSync(huskyBin)) {
  process.exit(0);
}

const result = spawnSync(huskyBin, [], {
  cwd: rootDir,
  stdio: "inherit",
  env: process.env,
});

if (result.error) {
  throw result.error;
}

process.exit(result.status ?? 1);
