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
    if (action && action[1].startsWith("docker://")) {
      if (!/@sha256:[0-9a-f]{64}$/.test(action[1])) {
        failures.push(`${name}:${index + 1}: Docker action is not pinned to a sha256 digest`);
      }
    } else if (action && !action[1].startsWith("./")) {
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

const releaseWorkflow = fs.readFileSync(path.join(workflowDir, "release.yml"), "utf8");
for (const [fragment, minimum, message] of [
  [
    "environment: release-signing",
    1,
    "desktop signing jobs must use the protected release-signing environment",
  ],
  [
    "environment: release-staging",
    1,
    "draft staging must use the protected release-staging environment",
  ],
  [
    "name: production-release",
    1,
    "publication must use the protected production-release environment",
  ],
  [
    "artifact-ids: ${{ needs.assemble-release.outputs.candidate_artifact_id }}",
    2,
    "staging and publication must download the immutable candidate by artifact ID",
  ],
  [
    "digest-mismatch: error",
    2,
    "candidate artifact digest mismatch must fail during staging and publication",
  ],
  ["release-assets.mjs compare", 2, "staging and publication must compare exact candidate bytes"],
  ["gh attestation verify", 1, "publication must verify candidate provenance"],
  [
    "github.rest.git.getRef",
    2,
    "draft mutation and publication must re-resolve the release tag from GitHub",
  ],
  ["github.rest.git.getTag", 2, "draft mutation and publication must peel annotated release tags"],
  [
    "EXPECTED_TAG_SHA: ${{ needs.verify-release.outputs.tag_sha }}",
    2,
    "draft mutation and publication must bind the current tag to the verified commit",
  ],
  [
    "if (resolvedTagSha !== expectedTagSha)",
    2,
    "draft mutation and publication must fail when the release tag moves",
  ],
]) {
  const count = releaseWorkflow.split(fragment).length - 1;
  if (count < minimum) failures.push(`release.yml: ${message}`);
}

let inJobs = false;
let currentJob = "";
let currentJobUsesSigningEnvironment = false;
for (const [index, line] of releaseWorkflow.split(/\r?\n/).entries()) {
  if (line === "jobs:") {
    inJobs = true;
    continue;
  }
  const job = inJobs ? line.match(/^  ([a-zA-Z0-9_-]+):\s*$/) : null;
  if (job) {
    currentJob = job[1];
    currentJobUsesSigningEnvironment = false;
  }
  if (/^    environment: release-signing\s*$/.test(line)) currentJobUsesSigningEnvironment = true;
  if (line.includes("${{ secrets.") && currentJob !== "build-desktop") {
    failures.push(
      `release.yml:${index + 1}: secret reference is outside the protected desktop signing job`,
    );
  }
  if (line.includes("${{ secrets.") && !currentJobUsesSigningEnvironment) {
    failures.push(
      `release.yml:${index + 1}: signing secret is referenced before a protected environment is declared`,
    );
  }
}

if (failures.length > 0) {
  console.error(failures.join("\n"));
  process.exit(1);
}

console.log(
  `Verified immutable action and toolchain references in ${workflowFiles.length} workflows.`,
);
