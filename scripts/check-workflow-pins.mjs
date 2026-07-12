#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const workflowDir = path.join(root, ".github", "workflows");
const workflowFiles = fs
  .readdirSync(workflowDir)
  .filter((name) => /\.ya?ml$/i.test(name))
  .sort();
const failures = [];

for (const name of workflowFiles) {
  const file = path.join(workflowDir, name);
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);

  for (const [index, line] of lines.entries()) {
    const action = line.match(/^\s*-?\s*uses:\s*([^\s#]+)(?:\s+#\s*(.+))?\s*$/);
    if (action && !action[1].startsWith("./") && !action[1].startsWith("docker://")) {
      const at = action[1].lastIndexOf("@");
      const ref = at === -1 ? "" : action[1].slice(at + 1);
      if (!/^[0-9a-f]{40}$/.test(ref)) {
        failures.push(`${name}:${index + 1}: action is not pinned to a 40-character commit SHA`);
      }
      if (!action[2] || !/\bv?\d+(?:\.\d+){0,2}\b/.test(action[2])) {
        failures.push(`${name}:${index + 1}: pinned action needs a version comment`);
      }
    }

    const nodeVersion = line.match(/^\s*node-version:\s*["']?([^"'\s#]+)["']?/);
    if (nodeVersion && !/^\d+\.\d+\.\d+$/.test(nodeVersion[1])) {
      failures.push(`${name}:${index + 1}: Node toolchain must use an exact x.y.z version`);
    }

    const rustToolchain = line.match(/^\s*toolchain:\s*["']?([^"'\s#]+)["']?/);
    if (rustToolchain && !/^\d+\.\d+\.\d+$/.test(rustToolchain[1])) {
      failures.push(`${name}:${index + 1}: Rust toolchain must use an exact x.y.z version`);
    }

    if (
      /cargo install cargo-audit/.test(line) &&
      !/--version\s+\d+\.\d+\.\d+\s+--locked/.test(line)
    ) {
      failures.push(
        `${name}:${index + 1}: cargo-audit install must pin an exact version and use --locked`,
      );
    }

    const syftVersion = line.match(/^\s*syft-version:\s*["']?([^"'\s#]+)["']?/);
    if (syftVersion && !/^v\d+\.\d+\.\d+$/.test(syftVersion[1])) {
      failures.push(`${name}:${index + 1}: Syft must use an exact release version`);
    }
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log(
  `Verified immutable action and toolchain references in ${workflowFiles.length} workflows.`,
);
