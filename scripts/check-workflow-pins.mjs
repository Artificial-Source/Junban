#!/usr/bin/env node
import { createHash } from "node:crypto";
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
const ciWorkflow = fs.readFileSync(path.join(workflowDir, "ci.yml"), "utf8");
const preflightWorkflowPath = path.join(workflowDir, "release-controller-preflight.yml");
if (!fs.existsSync(preflightWorkflowPath)) {
  failures.push(
    "release-controller-preflight.yml: missing reusable/manual controller preflight workflow",
  );
}
const preflightWorkflow = fs.existsSync(preflightWorkflowPath)
  ? fs.readFileSync(preflightWorkflowPath, "utf8")
  : "";
// This seals the complete privileged workflow, including its single reviewed step. Legitimate
// preflight edits must update this digest only after the entire normalized source is reviewed.
const reviewedPreflightWorkflowSha256 =
  "e02c47051dbc3af2afc1c6fef4d12d0130b6120bceed137d53783f6bc6db53cb";
const normalizedPreflightWorkflow = preflightWorkflow.replace(/\r\n?/g, "\n");
const actualPreflightWorkflowSha256 = createHash("sha256")
  .update(normalizedPreflightWorkflow, "utf8")
  .digest("hex");
if (actualPreflightWorkflowSha256 !== reviewedPreflightWorkflowSha256) {
  failures.push(
    "release-controller-preflight.yml: complete normalized source does not match the reviewed exact-source seal",
  );
}
const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const windowsStorageDurabilityCommand =
  'vitest run tests/utils/fsync-policy.test.ts tests/storage/markdown-backend.test.ts tests/cli/storage-migrate.test.ts --testNamePattern "Node fsync platform policy|Windows storage durability"';
if (packageJson.scripts?.["test:windows-storage-durability"] !== windowsStorageDurabilityCommand) {
  failures.push(
    "package.json: test:windows-storage-durability must keep the exact focused policy/transaction/migration command",
  );
}

function workflowJobBlock(workflow, name) {
  const match = workflow.match(
    new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:\\n|(?![\\s\\S]))`, "m"),
  );
  return match?.[0] ?? "";
}

for (const [workflow, file, job] of [
  [releaseWorkflow, "release.yml", "verify-release"],
  [ciWorkflow, "ci.yml", "performance"],
]) {
  const block = workflowJobBlock(workflow, job);
  if (!/^    runs-on:\s*ubuntu-24\.04\s*$/m.test(block)) {
    failures.push(`${file}: ${job} must run on exactly ubuntu-24.04`);
  }
}

function workflowStepBlocks(jobBlock) {
  const lines = jobBlock.split(/\r?\n/);
  const stepsIndex = lines.findIndex((line) => /^    steps:\s*$/.test(line));
  const scan = stepsIndex === -1 ? lines : lines.slice(stepsIndex + 1);
  const steps = [];
  let step;
  for (const line of scan) {
    // A sibling job-level key after steps ends the steps section.
    if (/^    [a-zA-Z0-9_-]+:/.test(line)) break;
    if (line.startsWith("      - ")) {
      if (step) steps.push(step);
      step = [line];
    } else if (step) {
      step.push(line);
    }
  }
  if (step) steps.push(step);
  return steps;
}

function normalizeWorkflowJobBlock(jobBlock) {
  const lines = jobBlock.split(/\r?\n/);
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

const windowsNativeSmoke = workflowJobBlock(ciWorkflow, "windows-native-desktop-runtime-smoke");
if (!/^    name: Windows Native Desktop Runtime Smoke$/m.test(windowsNativeSmoke)) {
  failures.push(
    "ci.yml: windows-native-desktop-runtime-smoke must expose exact context Windows Native Desktop Runtime Smoke",
  );
}
if (!/^    runs-on: windows-2025$/m.test(windowsNativeSmoke)) {
  failures.push("ci.yml: windows-native-desktop-runtime-smoke must run on exactly windows-2025");
}
if (!/^    permissions:\n      contents: read\n    steps:$/m.test(windowsNativeSmoke)) {
  failures.push(
    "ci.yml: windows-native-desktop-runtime-smoke must have only contents: read permission",
  );
}
const expectedWindowsNativeSmokeSteps = [
  [
    "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
    "        with:",
    "          persist-credentials: false",
  ],
  ["      - uses: pnpm/action-setup@0ebf47130e4866e96fce0953f49152a61190b271 # v6.0.9"],
  [
    "      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0",
    "        with:",
    "          node-version: 22.22.2",
    "          architecture: x64",
    "          cache: pnpm",
  ],
  [
    "      - uses: dtolnay/rust-toolchain@4be7066ada62dd38de10e7b70166bc74ed198c30 # action commit reviewed 2026-07-12",
    "        with:",
    "          toolchain: 1.93.0",
    "          targets: x86_64-pc-windows-msvc",
    "          components: rustfmt, clippy",
  ],
  ["      - run: pnpm install --frozen-lockfile"],
  ["      - run: pnpm build"],
  [
    "      - name: Windows Markdown Storage Durability (WIN-FSYNC-001)",
    "        timeout-minutes: 5",
    "        run: pnpm test:windows-storage-durability",
  ],
  ["      - run: pnpm prepare:tauri-desktop-server --target x86_64-pc-windows-msvc"],
  [
    "      - run: pnpm verify:tauri-sidecar",
    "        env:",
    "          TAURI_ENV_TARGET_TRIPLE: x86_64-pc-windows-msvc",
  ],
  ["      - run: pnpm test:desktop-server"],
  ["      - run: pnpm test:unified-desktop-runtime"],
  ["      - run: pnpm test:packaged-runtime"],
  [
    "      - name: Run target-native Rust gates",
    "        shell: bash",
    "        run: |",
    "          set -euo pipefail",
    "          cargo fmt --check --manifest-path src-tauri/Cargo.toml",
    "          cargo check --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
    "          cargo check --release --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
    "          cargo clippy --locked --target x86_64-pc-windows-msvc --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings",
    "          cargo test --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
  ],
];
const actualWindowsNativeSmokeSteps = workflowStepBlocks(windowsNativeSmoke).map((step) => {
  while (step.at(-1) === "") step.pop();
  return step;
});
if (
  JSON.stringify(actualWindowsNativeSmokeSteps) !== JSON.stringify(expectedWindowsNativeSmokeSteps)
) {
  failures.push(
    "ci.yml: windows-native-desktop-runtime-smoke must keep the exact pinned setup and ordered storage-durability/release-preparation/runtime commands",
  );
}

const markdownMeasurementSteps = workflowStepBlocks(
  workflowJobBlock(ciWorkflow, "performance"),
).filter((step) => step[0] === "      - name: Measure Markdown transaction amplification");
const markdownMeasurementCommands = [
  "          set -euo pipefail",
  "          mkdir -p performance-results",
  "          pnpm measure:markdown-transactions 2>&1 | tee performance-results/markdown-transactions.txt",
];
const markdownMeasurementRun = markdownMeasurementSteps[0]?.indexOf("        run: |") ?? -1;
if (
  markdownMeasurementSteps.length !== 1 ||
  markdownMeasurementRun === -1 ||
  markdownMeasurementSteps[0].slice(markdownMeasurementRun + 1).join("\n") !==
    markdownMeasurementCommands.join("\n")
) {
  failures.push(
    "ci.yml: performance Measure Markdown transaction amplification run body must use the exact pipefail-protected three-command sequence",
  );
}

function unquotedShellCode(line) {
  let code = "";
  let quote = "";
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (escaped) {
      code += " ";
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      code += " ";
      escaped = true;
      continue;
    }
    if (quote) {
      code += " ";
      if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"') {
      code += " ";
      quote = character;
      continue;
    }
    if (character === "#" && (index === 0 || /\s/.test(line[index - 1]))) {
      return code.padEnd(line.length);
    }
    code += character;
  }
  return code;
}

function shellEvents(line) {
  const code = unquotedShellCode(line);
  const events = [];
  const pipefail =
    /(?:^|[;&])\s*set\s+(?:(?:[+-][A-Za-z]+)\s+)*([+-][A-Za-z]*o)\s+pipefail(?=\s*(?:[;&]|$))/g;
  let match;
  while ((match = pipefail.exec(code))) {
    events.push({ index: match.index + match[0].indexOf("set"), pipefail: match[1][0] === "-" });
  }

  const tee = /\|(?!\|)\s*tee(?=\s|$)/g;
  while ((match = tee.exec(code))) {
    if (match.index === 0 || code[match.index - 1] !== "|") {
      events.push({ index: match.index, tee: true });
    }
  }
  return events.sort((left, right) => left.index - right.index);
}

function heredocOpeners(line) {
  const openers = [];
  let quote = "";
  let escaped = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === "\\" && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = "";
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "#" && (index === 0 || /\s/.test(line[index - 1]))) break;
    if (character !== "<" || line[index + 1] !== "<" || line[index + 2] === "<") continue;

    let cursor = index + 2;
    const stripTabs = line[cursor] === "-";
    if (stripTabs) cursor += 1;
    while (/\s/.test(line[cursor] ?? "")) cursor += 1;

    let delimiter = "";
    const delimiterQuote = line[cursor];
    if (delimiterQuote === "'" || delimiterQuote === '"') {
      const end = line.indexOf(delimiterQuote, cursor + 1);
      if (end === -1) continue;
      delimiter = line.slice(cursor + 1, end);
      cursor = end + 1;
    } else {
      const delimiterMatch = line.slice(cursor).match(/^[^\s;&|<>()]+/);
      if (!delimiterMatch) continue;
      delimiter = delimiterMatch[0];
      cursor += delimiter.length;
    }
    if (delimiter) openers.push({ delimiter, stripTabs });
    index = cursor - 1;
  }
  return openers;
}

for (const name of workflowFiles) {
  const lines = fs.readFileSync(path.join(workflowDir, name), "utf8").split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const run = lines[index].match(/^(\s*)(?:-\s+)?run:\s*[>|][+-]?\s*(?:#.*)?$/);
    if (!run) continue;

    const baseIndent = run[1].length;
    const block = [];
    let blockIndent;
    let cursor = index + 1;
    while (cursor < lines.length) {
      const line = lines[cursor];
      const indentation = line.match(/^\s*/)?.[0].length ?? 0;
      if (line.trim() !== "") {
        if (blockIndent === undefined) {
          if (indentation <= baseIndent) break;
          blockIndent = indentation;
        } else if (indentation < blockIndent) {
          break;
        }
      }
      block.push({ line, lineNumber: cursor + 1 });
      cursor += 1;
    }

    let pipefailEnabled = false;
    const heredocs = [];
    for (const entry of block) {
      const shellLine = entry.line.slice(blockIndent ?? 0);
      if (heredocs.length > 0) {
        const { delimiter, stripTabs } = heredocs[0];
        const candidate = stripTabs ? shellLine.replace(/^\t+/, "") : shellLine;
        if (candidate === delimiter) heredocs.shift();
        continue;
      }

      let unsafePipeline = false;
      for (const event of shellEvents(shellLine)) {
        if ("pipefail" in event) pipefailEnabled = event.pipefail;
        if (event.tee && !pipefailEnabled) unsafePipeline = true;
      }
      if (unsafePipeline) {
        failures.push(
          `${name}:${entry.lineNumber}: multiline run block with a real | tee pipeline must enable pipefail before the pipeline`,
        );
        break;
      }
      heredocs.push(...heredocOpeners(shellLine));
    }
    index = cursor - 1;
  }
}

for (const [fragment, minimum, message] of [
  [
    "environment: release-signing",
    1,
    "desktop signing jobs must use the protected release-signing environment",
  ],
  [
    "name: unsigned-desktop-${{ matrix.artifact }}",
    2,
    "unsigned builds must be uploaded and downloaded as immutable same-run artifacts",
  ],
  [
    "digest-mismatch: error",
    2,
    "unsigned builds and staging candidates must fail on artifact digest mismatch",
  ],
  [
    "node tauri-signer/tauri.js signer sign",
    1,
    "updater signatures must be generated post-build by the pinned Tauri signer",
  ],
  [
    "release-output/TAURI_UPDATER_PUBLIC_KEY",
    3,
    "the exact tagged updater public key must be checksum-carried into signing and then removed",
  ],
  [
    '"src-tauri/tauri.conf.json"',
    1,
    "the updater public key carrier must be read from the immutable tagged Tauri configuration",
  ],
  [
    '"${VERIFIER[@]}" -Vm minisign-verifier/work/artifact -x minisign-verifier/work/signature.minisig -p minisign-verifier/work/updater.pub',
    1,
    "every final updater signature must be cryptographically verified with the tagged public key",
  ],
  [
    "Updater signature unexpectedly verified with the fixed wrong key",
    1,
    "updater verification must exercise and enforce the wrong-key failure invariant",
  ],
  [
    "https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-wasm.gz",
    1,
    "the Minisign verifier must use the one official host-neutral WASM archive URL",
  ],
  [
    "n9yeMpp2w4paU/7VrG5LXOkYRXzRJxS5yhdm34590mVBXglsZnuhQ8ShQmGMrRMy8QSvBymzkCKMk3HRX3Gk+A==",
    1,
    "the Minisign 0.12 WASM verifier archive must have a reviewed SHA-512 integrity pin",
  ],
  [
    "bk3HemqvGRoy+5D/dVMUQHKMYLglD0jVnMm/0iGMH6ufZ+p8r14m6BpIixwij3PBvZdvORUp1YifTD8QxVZ1Nw==",
    1,
    "the independently fetched Tauri signer wrapper must have a reviewed SHA-512 integrity pin",
  ],
  [
    "Integrity mismatch for @tauri-apps/${entry.name}@${version}",
    1,
    "the independently fetched Tauri signer must fail closed on integrity mismatch",
  ],
  [
    "--config src-tauri/tauri.release.conf.json",
    1,
    "release builds must apply the hook-disabled release configuration",
  ],
  ["--no-sign", 1, "unsigned desktop bundling must explicitly disable signing"],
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
    1,
    "staging must download the immutable candidate by artifact ID",
  ],
  [
    "Downloaded candidate archive digest mismatch",
    1,
    "publication must download and digest-bind the candidate inside its single protected step",
  ],
  [
    "github.rest.actions.getArtifact",
    2,
    "staging and publication must bind the exact candidate artifact ID to its API digest",
  ],
  [
    "artifact.digest !== `sha256:${expectedDigest}`",
    2,
    "staging and publication must compare the upload digest with the API's canonical digest",
  ],
  [
    "artifact.workflow_run?.id !== context.runId",
    2,
    "staging and publication must bind the candidate to the current workflow run",
  ],
  [
    "Upload and byte-bind immutable candidate assets by exact release ID",
    1,
    "staging must upload and byte-bind candidate assets through one exact release-ID step",
  ],
  [
    "Remote bytes differ from immutable candidate",
    1,
    "staging must compare every remote asset byte to the immutable candidate",
  ],
  [
    "const remotePath = path.join(approvedAssets, name);",
    1,
    "publication must retain the actual re-downloaded remote assets for provenance verification",
  ],
  [
    "'attestation', 'verify', remotePath",
    1,
    "publication must verify provenance against actual re-downloaded remote assets",
  ],
  [
    "IMMUTABLE_RELEASES_ENABLED: ${{ vars.IMMUTABLE_RELEASES_ENABLED }}",
    1,
    "publication must require the immutable-releases activation variable",
  ],
  [
    "RELEASE_ACCESS_REVIEWED: ${{ vars.RELEASE_ACCESS_REVIEWED }}",
    1,
    "publication must require the release-access review activation variable",
  ],
  [
    "process.env.IMMUTABLE_RELEASES_ENABLED !== 'true'",
    1,
    "publication must fail closed unless immutable releases are affirmed",
  ],
  [
    "process.env.RELEASE_ACCESS_REVIEWED !== 'true'",
    1,
    "publication must fail closed unless release access restriction is affirmed",
  ],
  [
    "return `${asset.id}\\0${asset.name}\\0${asset.size}\\0${asset.updated_at}`;",
    1,
    "publication must snapshot remote asset IDs, names, sizes, and update timestamps",
  ],
  [
    "headers: { ...apiHeaders, 'if-none-match': etag }",
    1,
    "publication must use ETag conditional requests for final freshness checks",
  ],
  [
    "changed after byte/provenance verification",
    1,
    "publication must fail if a conditional freshness check detects a change",
  ],
  [
    "PATCH /repos/{owner}/{repo}/releases/{release_id}",
    1,
    "publication must transition the verified draft with the releases API",
  ],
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

function jobBlock(name) {
  return workflowJobBlock(releaseWorkflow, name);
}

const unsignedBuild = jobBlock("build-desktop-unsigned");
const buildCli = jobBlock("build-cli");
const signingJob = jobBlock("sign-desktop");
const releaseMatrixRows = [
  ["ubuntu-24.04", "linux-x86_64", "x86_64-unknown-linux-gnu"],
  ["macos-15-intel", "macos-x86_64", "x86_64-apple-darwin"],
  ["macos-15", "macos-aarch64", "aarch64-apple-darwin"],
  ["windows-2025", "windows-x86_64", "x86_64-pc-windows-msvc"],
  ["windows-11-arm", "windows-aarch64", "aarch64-pc-windows-msvc"],
];
for (const [platform, artifact, target] of releaseMatrixRows) {
  const row = `- platform: ${platform}\n            artifact: ${artifact}\n            node_arch: ${artifact.endsWith("aarch64") ? "arm64" : "x64"}\n            rust_target: ${target}`;
  if (!unsignedBuild.includes(row)) {
    failures.push(`release.yml: missing required native unsigned-build matrix row ${artifact}`);
  }
  if (!signingJob.includes(`- platform: ${platform}\n            artifact: ${artifact}`)) {
    failures.push(`release.yml: missing required native signing matrix row ${artifact}`);
  }
}
const targetNativeToolchain = [
  "          toolchain: 1.93.0",
  "          targets: ${{ matrix.rust_target }}",
  "          components: rustfmt, clippy",
].join("\n");
if (!unsignedBuild.includes(targetNativeToolchain)) {
  failures.push(
    "release.yml: target-native Rust 1.93.0 toolchain must install the exact rustfmt and clippy components for the matrix target",
  );
}
const expectedReleaseRustGate = [
  "      - name: Run target-native Rust gates",
  "        shell: bash",
  "        run: |",
  "          set -euo pipefail",
  "          cargo fmt --check --manifest-path src-tauri/Cargo.toml",
  '          cargo check --locked --target "${{ matrix.rust_target }}" --manifest-path src-tauri/Cargo.toml',
  '          cargo check --release --locked --target "${{ matrix.rust_target }}" --manifest-path src-tauri/Cargo.toml',
  '          cargo clippy --locked --target "${{ matrix.rust_target }}" --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings',
  '          cargo test --locked --target "${{ matrix.rust_target }}" --manifest-path src-tauri/Cargo.toml',
];
const releaseRustGateSteps = workflowStepBlocks(unsignedBuild)
  .filter((step) => step[0] === expectedReleaseRustGate[0])
  .map((step) => {
    while (step.at(-1) === "") step.pop();
    return step;
  });
if (
  releaseRustGateSteps.length !== 1 ||
  JSON.stringify(releaseRustGateSteps[0]) !== JSON.stringify(expectedReleaseRustGate)
) {
  failures.push(
    "release.yml: every native matrix row must keep the exact ordered debug/release/Clippy/test Rust gates for its matrix target and manifest",
  );
}

for (const gate of [
  "pnpm test:desktop-server",
  "pnpm test:unified-desktop-runtime",
  "pnpm test:packaged-runtime",
  'cargo test --locked --target "${{ matrix.rust_target }}"',
  "node scripts/finalize-source-appimage.mjs",
  "node scripts/verify-source-appimage.mjs",
  "pnpm verify:tauri-bundle-resources",
]) {
  if (!unsignedBuild.includes(gate)) {
    failures.push(`release.yml: unsigned native build is missing required gate ${gate}`);
  }
}
const packageIndex = unsignedBuild.indexOf("pnpm exec tauri build --ci --no-sign");
const releaseRustGateIndex = unsignedBuild.indexOf(expectedReleaseRustGate.join("\n"));
const packagedRuntimeIndex = unsignedBuild.indexOf("pnpm test:packaged-runtime");
if (
  releaseRustGateIndex === -1 ||
  packagedRuntimeIndex === -1 ||
  releaseRustGateIndex < packagedRuntimeIndex ||
  packageIndex === -1 ||
  releaseRustGateIndex > packageIndex
) {
  failures.push(
    "release.yml: exact target-native Rust gates must follow prepared runtime gates and precede Tauri packaging",
  );
}
const appImageFinalizationIndex = unsignedBuild.indexOf(
  "node scripts/finalize-source-appimage.mjs",
);
const appImageVerificationIndex = unsignedBuild.indexOf("node scripts/verify-source-appimage.mjs");
const finalBundleVerificationIndex = unsignedBuild.indexOf("pnpm verify:tauri-bundle-resources");
const unsignedCollectionIndex = unsignedBuild.indexOf(
  "node scripts/release-assets.mjs collect-unsigned",
);
for (const [gate, index] of [
  ["staged desktop-server smoke", unsignedBuild.indexOf("pnpm test:desktop-server")],
  ["unified desktop runtime", unsignedBuild.indexOf("pnpm test:unified-desktop-runtime")],
  ["packaged runtime", unsignedBuild.indexOf("pnpm test:packaged-runtime")],
  [
    "target-native Rust test",
    unsignedBuild.indexOf('cargo test --locked --target "${{ matrix.rust_target }}"'),
  ],
]) {
  if (index === -1 || packageIndex === -1 || index > packageIndex) {
    failures.push(`release.yml: ${gate} must run before Tauri packaging`);
  }
}
if (
  appImageFinalizationIndex === -1 ||
  appImageVerificationIndex < appImageFinalizationIndex ||
  unsignedCollectionIndex < appImageVerificationIndex ||
  packageIndex === -1 ||
  appImageFinalizationIndex < packageIndex
) {
  failures.push(
    "release.yml: exact AppImage finalization and verification must run after Tauri packaging",
  );
}
if (
  finalBundleVerificationIndex === -1 ||
  packageIndex === -1 ||
  finalBundleVerificationIndex < packageIndex
) {
  failures.push("release.yml: final package resource verification must run after Tauri packaging");
}
if (
  !unsignedBuild.includes('--target "${{ matrix.rust_target }}"') ||
  !unsignedBuild.includes('--bundle "src-tauri/target/${{ matrix.rust_target }}/release/bundle"')
) {
  failures.push(
    "release.yml: final package verifier must receive the exact target and deterministic bundle path",
  );
}
const cliSmokeCommand =
  'npm install --global --prefix "$RUNNER_TEMP/junban-cli-smoke" ./release-output/junban-cli.tgz';
if (!buildCli.split(/\r?\n/).some((line) => line.trim() === cliSmokeCommand)) {
  failures.push(
    "release.yml: CLI smoke must install the exact ./release-output/junban-cli.tgz local tarball",
  );
}

const stagingJob = jobBlock("stage-draft");
const publicationJob = jobBlock("publish");
if (!unsignedBuild) failures.push("release.yml: missing secretless build-desktop-unsigned job");
if (!buildCli) failures.push("release.yml: missing build-cli job");
if (!signingJob) failures.push("release.yml: missing protected sign-desktop job");
if (!stagingJob) failures.push("release.yml: missing protected stage-draft job");
if (!publicationJob) failures.push("release.yml: missing protected publish job");
for (const [pattern, message] of [
  [/environment:\s*release-signing/, "unsigned build must not use the signing environment"],
  [/\$\{\{\s*secrets\./, "unsigned build must not reference secrets"],
]) {
  if (pattern.test(unsignedBuild)) failures.push(`release.yml: ${message}`);
}
for (const [pattern, message] of [
  [/actions\/checkout@/, "signing job must not checkout repository code"],
  [/pnpm\/action-setup@/, "signing job must not set up pnpm"],
  [/\bpnpm\s+(?:install|build|exec)\b/, "signing job must not run package or build commands"],
  [/\bcargo\b/, "signing job must not run Cargo"],
  [/\btauri\s+(?:build|bundle)\b/, "signing job must not run Tauri build or bundle commands"],
  [/tauri-apps\/tauri-action@/, "signing job must not use the repository-building Tauri action"],
]) {
  if (pattern.test(signingJob)) failures.push(`release.yml: ${message}`);
}

const portableSignatureCollector = [
  "          signatures=()",
  "          while IFS= read -r -d '' signature; do",
  '            signatures+=("$signature")',
  "          done < <(find release-output -maxdepth 1 -type f -name '*.sig' -print0)",
].join("\n");
if (!signingJob.includes(portableSignatureCollector)) {
  failures.push(
    "release.yml: signer must use the exact Bash-3.2-compatible null-delimited top-level signature collector",
  );
}
const windowsOnlyForceLocalGuard = [
  "          TAURI_TAR=(tar)",
  '          if [ "${{ runner.os }}" = "Windows" ]; then',
  "            TAURI_TAR=(tar --force-local)",
  "          fi",
].join("\n");
if (!signingJob.includes(windowsOnlyForceLocalGuard)) {
  failures.push(
    "release.yml: signer must use a nonempty tar command array and add --force-local only on Windows",
  );
}
const forceLocalTarExtractions = [
  '"${TAURI_TAR[@]}" -xzf "$RUNNER_TEMP/tauri-signer-download/cli.tgz" --strip-components=1 -C tauri-signer',
  '"${TAURI_TAR[@]}" -xzf "$RUNNER_TEMP/tauri-signer-download/native.tgz" --strip-components=1 -C "tauri-signer/node_modules/@tauri-apps/$NATIVE_NAME"',
];
for (const fragment of forceLocalTarExtractions) {
  if (!signingJob.includes(fragment)) {
    failures.push(
      "release.yml: signer must extract both checksum-pinned Tauri packages through TAURI_TAR",
    );
    break;
  }
}
if (/^\s*tar\s+--force-local\b/m.test(signingJob)) {
  failures.push("release.yml: signer must not pass GNU tar --force-local unconditionally");
}
const verifiedMinisignArchivePath = [
  '          VERIFIER_ARCHIVE_PATH="$RUNNER_TEMP/minisign-verifier-download/$VERIFIER_ARCHIVE"',
  "          export VERIFIER_ARCHIVE_PATH VERIFIER_INTEGRITY",
  '            --output "$VERIFIER_ARCHIVE_PATH"',
  "          const archive = process.env.VERIFIER_ARCHIVE_PATH;",
  '          if (!archive) throw new Error("Minisign verifier archive path is missing");',
];
if (!verifiedMinisignArchivePath.every((fragment) => signingJob.includes(fragment))) {
  failures.push(
    "release.yml: signer must download and hash Minisign through one exported verified archive path",
  );
}
if (
  !signingJob.includes('fs.writeFileSync("minisign-verifier/minisign.wasm", zlib.gunzipSync(bytes)')
) {
  failures.push("release.yml: signer must gunzip the pinned Minisign WASM archive with Node zlib");
}
const wasiVerifierContract = [
  "VERIFIER=(node --no-warnings minisign-verifier/minisign.cjs)",
  "returnOnExit: true",
  "process.exitCode = wasi.start(instance);",
  '"/verify": workRoot',
  'if (relative.startsWith("..") || path.isAbsolute(relative))',
  'cp "$artifact" minisign-verifier/work/artifact',
  'cp "$decoded_signature" minisign-verifier/work/signature.minisig',
  "cp minisign-verifier/updater.pub minisign-verifier/work/updater.pub",
  '"${VERIFIER[@]}" -Vm minisign-verifier/work/artifact -x minisign-verifier/work/signature.minisig -P',
  '"${VERIFIER[@]}" -Vm minisign-verifier/work/artifact -x minisign-verifier/work/signature.minisig -p minisign-verifier/work/updater.pub',
];
for (const fragment of wasiVerifierContract) {
  if (!signingJob.includes(fragment)) {
    failures.push(
      "release.yml: signer must keep the host-neutral WASI Minisign verifier contract with staged public inputs",
    );
    break;
  }
}
const wasiPathArgumentClassification = [
  'const isMessageFlag = arg === "-m" || arg === "-Vm";',
  'if (isMessageFlag || arg === "-x" || arg === "-p") {',
  "mapped.push(toGuestPath(argv[i + 1]));",
];
if (!wasiPathArgumentClassification.every((fragment) => signingJob.includes(fragment))) {
  failures.push(
    "release.yml: WASI verifier must map only path-valued -m/-Vm, -x, and -p arguments",
  );
}
if (
  /if\s*\([^\n]*arg\s*===\s*["']-P["'][^\n]*\)/.test(signingJob) ||
  /if\s*\([^\n]*["']-P["']\s*===\s*arg[^\n]*\)/.test(signingJob)
) {
  failures.push(
    "release.yml: WASI verifier must leave inline public-key -P unmapped as a host path",
  );
}
if (/if\s*\(\s*!arg\.startsWith\(["']-["']\)/.test(signingJob)) {
  failures.push("release.yml: WASI verifier must not map every non-flag argument as a host path");
}
if ((signingJob.match(/preopens\s*:/g) || []).length !== 1) {
  failures.push("release.yml: WASI verifier must declare exactly one staging preopen");
}
const preopenBlock = signingJob.match(/preopens:\s*\{[^}]*\}/);
const preopenMounts = preopenBlock?.[0].match(/["']\/[^"']+["']\s*:/g) ?? [];
if (
  !preopenBlock ||
  !preopenBlock[0].includes('"/verify": workRoot') ||
  preopenMounts.length !== 1 ||
  /release-output/.test(preopenBlock[0])
) {
  failures.push(
    "release.yml: WASI verifier must keep exactly one staging preopen at /verify -> workRoot",
  );
}
if (
  /"\$\{VERIFIER\[@\]\}"[^\n]*(?:release-output\/|\$artifact|\$decoded_signature)/.test(signingJob)
) {
  failures.push(
    "release.yml: WASI verifier must not receive original release-output paths as arguments",
  );
}
if (
  /(?:cp|mv|install|tee|cat|printf|echo|writeFile(?:Sync)?)[^\n]*TAURI_SIGNING_PRIVATE_KEY(?:_PASSWORD)?[^\n]*minisign-verifier\/work/.test(
    signingJob,
  ) ||
  /(?:cp|mv|install|tee|cat|printf|echo|writeFile(?:Sync)?)[^\n]*minisign-verifier\/work[^\n]*TAURI_SIGNING_PRIVATE_KEY(?:_PASSWORD)?/.test(
    signingJob,
  ) ||
  /minisign-verifier\/work\/[^\s"']*[^\n]*\$TAURI_SIGNING_PRIVATE_KEY(?:_PASSWORD)?/.test(
    signingJob,
  ) ||
  /\$TAURI_SIGNING_PRIVATE_KEY(?:_PASSWORD)?[^\n]*minisign-verifier\/work/.test(signingJob)
) {
  failures.push(
    "release.yml: signer must never copy or write TAURI_SIGNING_PRIVATE_KEY material into minisign-verifier/work",
  );
}
for (const [pattern, message] of [
  [/\bmapfile\b/, "signer must not use Bash-4-only mapfile"],
  [/\bsort\s+-z\b/, "signer must not use GNU sort -z for signature discovery"],
  [
    /minisign-0\.12-(?:linux\.tar\.gz|macos\.zip|win64\.zip)/,
    "signer must not select host-native Minisign verifier archives",
  ],
  [/Expand-Archive/, "signer must not use PowerShell archive extraction for Minisign"],
  [/minisign-verifier\/minisign\.exe/, "signer must not use a native Minisign executable"],
]) {
  if (pattern.test(signingJob)) failures.push(`release.yml: ${message}`);
}
for (const [job, label] of [
  [stagingJob, "staging"],
  [publicationJob, "publication"],
]) {
  for (const [pattern, message] of [
    [/actions\/checkout@/, `${label} write-token job must not checkout repository code`],
    [/scripts\//, `${label} write-token job must not execute checked-out repository scripts`],
    [
      /release-assets\.mjs/,
      `${label} write-token job must not invoke tag-controlled release tooling`,
    ],
  ]) {
    if (pattern.test(job)) failures.push(`release.yml: ${message}`);
  }
  if (!/actions:\s*read/.test(job)) {
    failures.push(`release.yml: ${label} must use explicit least-privilege actions: read`);
  }
  if (!/contents:\s*write/.test(job)) {
    failures.push(
      `release.yml: ${label} must retain explicit contents: write publication permission`,
    );
  }
}
function normalizeWorkflowStep(step) {
  const normalized = [...step];
  while (normalized.at(-1) === "") normalized.pop();
  return normalized;
}

const expectedStagingJobHeader = [
  "  stage-draft:",
  "    name: Stage Verified Draft Release",
  "    needs: [verify-release, assemble-release]",
  "    runs-on: ubuntu-22.04",
  "    environment: release-staging",
  "    permissions:",
  "      actions: read",
  "      contents: write",
  "    outputs:",
  "      release_id: ${{ steps.release.outputs.result }}",
  "    steps:",
  "      # No checkout: a write-token job must never execute tag-controlled repository code.",
].join("\n");
const expectedStagingSteps = [
  [
    "      - name: Bind the verified candidate artifact ID to its immutable digest",
    "        uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0",
    "        env:",
    "          CANDIDATE_ARTIFACT_ID: ${{ needs.assemble-release.outputs.candidate_artifact_id }}",
    "          CANDIDATE_DIGEST: ${{ needs.assemble-release.outputs.candidate_artifact_digest }}",
    "          EXPECTED_ARTIFACT_NAME: release-candidate-${{ needs.verify-release.outputs.tag_name }}",
    "        with:",
    "          script: |",
    "            const artifactId = Number(process.env.CANDIDATE_ARTIFACT_ID);",
    "            const expectedDigest = process.env.CANDIDATE_DIGEST;",
    "            if (!Number.isSafeInteger(artifactId) || artifactId <= 0) throw new Error('Candidate artifact ID is invalid');",
    "            if (!/^[0-9a-f]{64}$/.test(expectedDigest)) throw new Error('Candidate artifact digest is invalid');",
    "            const artifact = (await github.rest.actions.getArtifact({ ...context.repo, artifact_id: artifactId })).data;",
    "            if (artifact.expired) throw new Error(`Candidate artifact ${artifactId} is expired`);",
    "            if (artifact.name !== process.env.EXPECTED_ARTIFACT_NAME) throw new Error(`Candidate artifact name mismatch: ${artifact.name}`);",
    "            if (artifact.digest !== `sha256:${expectedDigest}`) throw new Error(`Candidate artifact digest mismatch: ${artifact.digest}`);",
    "            if (artifact.workflow_run?.id !== context.runId) throw new Error(`Candidate artifact is from workflow run ${artifact.workflow_run?.id}, not ${context.runId}`);",
  ],
  [
    "      - name: Download this run's immutable candidate by artifact ID",
    "        uses: actions/download-artifact@3e5f45b2cfb9172054b4087a40e8e0b5a5461e7c # v8.0.1",
    "        with:",
    "          artifact-ids: ${{ needs.assemble-release.outputs.candidate_artifact_id }}",
    "          path: candidate",
    "          digest-mismatch: error",
  ],
  [
    "      - name: Verify immutable candidate with fixed inline standard tooling",
    "        env:",
    "          CANDIDATE_DIGEST: ${{ needs.assemble-release.outputs.candidate_artifact_digest }}",
    "        run: |",
    "          set -euo pipefail",
    '          test -n "$CANDIDATE_DIGEST"',
    "          python3 - <<'PY'",
    "          import hashlib",
    "          import re",
    "          import stat",
    "          from pathlib import Path",
    "",
    '          candidate = Path("candidate")',
    "          top = {entry.name: entry for entry in candidate.iterdir()}",
    '          if set(top) != {"release-assets", "release-notes.md"}:',
    '              raise SystemExit(f"Unexpected candidate artifact contents: {sorted(top)}")',
    '          if not top["release-assets"].is_dir() or top["release-assets"].is_symlink():',
    '              raise SystemExit("Candidate release-assets is not a real directory")',
    '          notes_mode = top["release-notes.md"].lstat().st_mode',
    '          if not stat.S_ISREG(notes_mode) or top["release-notes.md"].is_symlink():',
    '              raise SystemExit("Candidate release notes are not a regular file")',
    "",
    '          root = top["release-assets"]',
    "          files = {}",
    "          for entry in root.iterdir():",
    "              mode = entry.lstat().st_mode",
    "              if not stat.S_ISREG(mode) or entry.is_symlink():",
    '                  raise SystemExit(f"Candidate contains a non-regular asset: {entry.name}")',
    '              if not re.fullmatch(r"[A-Za-z0-9@._+-]+", entry.name):',
    '                  raise SystemExit(f"Candidate contains an unsafe asset name: {entry.name}")',
    "              files[entry.name] = entry",
    '          manifest = files.get("SHA256SUMS")',
    "          if manifest is None:",
    '              raise SystemExit("Candidate has no SHA256SUMS")',
    "          sums = {}",
    '          for line in manifest.read_text(encoding="utf-8").splitlines():',
    '              match = re.fullmatch(r"([0-9a-f]{64})  ([A-Za-z0-9@._+-]+)", line)',
    "              if not match or match.group(2) in sums:",
    '                  raise SystemExit(f"Malformed or duplicate SHA256SUMS line: {line}")',
    "              sums[match.group(2)] = match.group(1)",
    '          expected = set(files) - {"SHA256SUMS"}',
    "          if set(sums) != expected:",
    '              raise SystemExit("SHA256SUMS does not cover the exact candidate asset set")',
    "          for name, digest in sums.items():",
    "              if hashlib.sha256(files[name].read_bytes()).hexdigest() != digest:",
    '                  raise SystemExit(f"Candidate checksum mismatch: {name}")',
    '          Path("/tmp/candidate-assets.list").write_text("".join(f"{name}\\n" for name in sorted(files)), encoding="utf-8")',
    '          print(f"Verified {len(files)} immutable candidate assets")',
    "          PY",
  ],
  [
    "      - name: Create or update draft release only",
    "        id: release",
    "        uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0",
    "        env:",
    "          TAG_NAME: ${{ needs.verify-release.outputs.tag_name }}",
    "          EXPECTED_TAG_SHA: ${{ needs.verify-release.outputs.tag_sha }}",
    "          APPLE_SIGNING_ENABLED: ${{ vars.APPLE_SIGNING_ENABLED }}",
    "          WINDOWS_SIGNING_ENABLED: ${{ vars.WINDOWS_SIGNING_ENABLED }}",
    "        with:",
    "          script: |",
    "            const fs = require('node:fs');",
    "            const tag = process.env.TAG_NAME;",
    "            const baseNotes = fs.readFileSync('candidate/release-notes.md', 'utf8').trim();",
    "            const apple = process.env.APPLE_SIGNING_ENABLED === 'true'",
    "              ? 'Apple Developer ID signed, notarized, and workflow-verified.'",
    "              : '**UNSIGNED macOS channel:** Developer ID/notarization is not activated; Gatekeeper warnings are expected.';",
    "            const windows = process.env.WINDOWS_SIGNING_ENABLED === 'true'",
    "              ? 'Windows Authenticode signed and workflow-verified.'",
    "              : '**UNSIGNED Windows channel:** Authenticode is not activated; SmartScreen warnings are expected.';",
    "            const body = `${baseNotes}\\n\\n## Artifact trust\\n\\n- Tauri updater signatures: required and verified before staging.\\n- ${apple}\\n- ${windows}\\n- Verify SHA-256 with \\`SHA256SUMS\\`; verify provenance with \\`gh attestation verify\\` as documented.`;",
    "            const expectedTagSha = process.env.EXPECTED_TAG_SHA;",
    "            if (!/^[0-9a-f]{40}$/.test(expectedTagSha)) throw new Error('Verified tag SHA is invalid');",
    "            async function resolveTagCommit(tagName) {",
    "              const fullRef = `refs/tags/${tagName}`;",
    "              let object;",
    "              try {",
    "                const response = await github.rest.git.getRef({",
    "                  ...context.repo,",
    "                  ref: fullRef.slice('refs/'.length),",
    "                });",
    "                object = response.data.object;",
    "              } catch (error) {",
    "                if (error.status === 404) throw new Error(`Verified release tag ${fullRef} is missing`);",
    "                throw error;",
    "              }",
    "              const seen = new Set();",
    "              while (object.type === 'tag') {",
    "                if (seen.has(object.sha)) throw new Error(`Annotated tag cycle while peeling ${fullRef}`);",
    "                seen.add(object.sha);",
    "                object = (await github.rest.git.getTag({",
    "                  ...context.repo,",
    "                  tag_sha: object.sha,",
    "                })).data.object;",
    "              }",
    "              if (object.type !== 'commit') throw new Error(`${fullRef} does not peel to a commit`);",
    "              return object.sha;",
    "            }",
    "            async function listExactTagReleases(tagName) {",
    "              const releases = await github.paginate(github.rest.repos.listReleases, {",
    "                ...context.repo,",
    "                per_page: 100,",
    "              });",
    "              return releases.filter((entry) => entry.tag_name === tagName);",
    "            }",
    "            // Enumerate every release; getReleaseByTag does not reliably return drafts.",
    "            const exactTagReleases = await listExactTagReleases(tag);",
    "            if (exactTagReleases.length > 1) {",
    "              throw new Error(`Refusing draft mutation: found ${exactTagReleases.length} releases for exact tag ${tag}`);",
    "            }",
    "            // Resolve the exact GitHub tag ref after candidate verification and immediately before draft mutation.",
    "            const resolvedTagSha = await resolveTagCommit(tag);",
    "            if (resolvedTagSha !== expectedTagSha) {",
    "              throw new Error(`refs/tags/${tag} moved: expected ${expectedTagSha}, found ${resolvedTagSha}`);",
    "            }",
    "            let releaseId;",
    "            if (exactTagReleases.length === 1) {",
    "              const existing = exactTagReleases[0];",
    "              if (!existing.draft) throw new Error(`Refusing to modify already-published release ${tag}`);",
    "              releaseId = existing.id;",
    "              if (!Number.isSafeInteger(releaseId) || releaseId <= 0) throw new Error('Existing draft release ID is invalid');",
    "              await github.rest.repos.updateRelease({",
    "                ...context.repo,",
    "                release_id: releaseId,",
    "                name: `ASF Junban ${tag}`,",
    "                body,",
    "                draft: true,",
    "              });",
    "            } else {",
    "              const created = (await github.rest.repos.createRelease({",
    "                ...context.repo,",
    "                tag_name: tag,",
    "                name: `ASF Junban ${tag}`,",
    "                body,",
    "                draft: true,",
    "                prerelease: false,",
    "              })).data;",
    "              releaseId = created.id;",
    "              if (!Number.isSafeInteger(releaseId) || releaseId <= 0) throw new Error('Created draft release ID is invalid');",
    "            }",
    "            const RELEASE_LIST_VISIBILITY_ATTEMPTS = 15;",
    "            const RELEASE_LIST_VISIBILITY_DELAY_MS = 2000;",
    "            async function sleep(ms) {",
    "              await new Promise((resolve) => setTimeout(resolve, ms));",
    "            }",
    "            async function getExactRelease(id) {",
    "              if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`Release ID ${id} is invalid`);",
    "              const selected = (await github.rest.repos.getRelease({",
    "                ...context.repo,",
    "                release_id: id,",
    "              })).data;",
    "              if (!Number.isSafeInteger(selected.id) || selected.id <= 0) {",
    "                throw new Error(`getRelease returned a malformed release ID for ${id}`);",
    "              }",
    "              if (selected.id !== id) {",
    "                throw new Error(`getRelease ID ${selected.id} does not match selected ${id}`);",
    "              }",
    "              if (selected.tag_name !== tag) {",
    "                throw new Error(`getRelease tag ${selected.tag_name} does not match ${tag}`);",
    "              }",
    "              if (selected.draft !== true) {",
    "                throw new Error(`getRelease ${id} is not a draft`);",
    "              }",
    "              if (selected.published_at != null) {",
    "                throw new Error(`getRelease ${id} has published_at set`);",
    "              }",
    "              return selected;",
    "            }",
    "            async function awaitExactTagReleaseVisibility(tagName, expectedReleaseId) {",
    "              for (let attempt = 1; attempt <= RELEASE_LIST_VISIBILITY_ATTEMPTS; attempt++) {",
    "                const exact = await listExactTagReleases(tagName);",
    "                if (exact.length > 1) {",
    "                  throw new Error(`Post-mutation exact-tag release count is ${exact.length}, expected 1 for ${tagName}`);",
    "                }",
    "                if (exact.length === 1) {",
    "                  const entry = exact[0];",
    "                  if (!Number.isSafeInteger(entry.id) || entry.id <= 0) {",
    "                    throw new Error(`Post-mutation release ID is malformed for ${tagName}`);",
    "                  }",
    "                  if (entry.id !== expectedReleaseId) {",
    "                    throw new Error(`Post-mutation release ID ${entry.id} does not match selected ${expectedReleaseId}`);",
    "                  }",
    "                  if (entry.tag_name !== tagName) {",
    "                    throw new Error(`Post-mutation release tag ${entry.tag_name} does not match ${tagName}`);",
    "                  }",
    "                  if (entry.draft !== true) {",
    "                    throw new Error(`Post-mutation release ${expectedReleaseId} is not a draft`);",
    "                  }",
    "                  if (entry.published_at != null) {",
    "                    throw new Error(`Post-mutation release ${expectedReleaseId} has published_at set`);",
    "                  }",
    "                  return entry;",
    "                }",
    "                if (attempt === RELEASE_LIST_VISIBILITY_ATTEMPTS) {",
    "                  throw new Error(`Post-mutation exact-tag release count is 0 after ${RELEASE_LIST_VISIBILITY_ATTEMPTS} attempts for ${tagName}`);",
    "                }",
    "                await sleep(RELEASE_LIST_VISIBILITY_DELAY_MS);",
    "              }",
    "              throw new Error(`Post-mutation exact-tag visibility exhausted for ${tagName}`);",
    "            }",
    "            await getExactRelease(releaseId);",
    "            await awaitExactTagReleaseVisibility(tag, releaseId);",
    "            for (const asset of await github.paginate(github.rest.repos.listReleaseAssets, {",
    "              ...context.repo,",
    "              release_id: releaseId,",
    "              per_page: 100,",
    "            })) {",
    "              await github.rest.repos.deleteReleaseAsset({ ...context.repo, asset_id: asset.id });",
    "            }",
    "            return releaseId;",
  ],
  [
    "      - name: Upload and byte-bind immutable candidate assets by exact release ID",
    "        uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0",
    "        env:",
    "          RELEASE_ID: ${{ steps.release.outputs.result }}",
    "        with:",
    "          script: |",
    "            const fs = require('node:fs');",
    "            const path = require('node:path');",
    "            const releaseId = Number(process.env.RELEASE_ID);",
    "            if (!Number.isSafeInteger(releaseId) || releaseId <= 0) throw new Error('Draft release ID is invalid');",
    "            const assetsRoot = path.resolve('candidate/release-assets');",
    "            const names = [];",
    "            for (const entry of fs.readdirSync(assetsRoot, { withFileTypes: true })) {",
    "              const absolute = path.join(assetsRoot, entry.name);",
    "              const stat = fs.lstatSync(absolute);",
    "              if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Candidate contains a non-regular asset: ${entry.name}`);",
    "              if (!/^[A-Za-z0-9@._+-]+$/.test(entry.name)) throw new Error(`Candidate contains an unsafe asset name: ${entry.name}`);",
    "              names.push(entry.name);",
    "            }",
    "            names.sort();",
    "            if (names.length === 0) throw new Error('No verified candidate assets to upload');",
    "            for (const name of names) {",
    "              let bytes = fs.readFileSync(path.join(assetsRoot, name));",
    "              await github.rest.repos.uploadReleaseAsset({",
    "                ...context.repo,",
    "                release_id: releaseId,",
    "                name,",
    "                data: bytes,",
    "                headers: {",
    "                  'content-type': 'application/octet-stream',",
    "                  'content-length': bytes.length,",
    "                },",
    "              });",
    "              bytes = undefined;",
    "            }",
    "            const remoteAssets = await github.paginate(github.rest.repos.listReleaseAssets, {",
    "              ...context.repo,",
    "              release_id: releaseId,",
    "              per_page: 100,",
    "            });",
    "            if (remoteAssets.length !== names.length) {",
    "              throw new Error(`Remote asset count ${remoteAssets.length} differs from candidate count ${names.length}`);",
    "            }",
    "            const remoteByName = new Map();",
    "            for (const asset of remoteAssets) {",
    "              if (remoteByName.has(asset.name)) throw new Error(`Duplicate remote asset name: ${asset.name}`);",
    "              if (!Number.isSafeInteger(asset.id) || asset.id <= 0) throw new Error(`Remote asset ${asset.name} has an invalid ID`);",
    "              if (asset.state !== 'uploaded') throw new Error(`Remote asset ${asset.name} is not fully uploaded`);",
    "              remoteByName.set(asset.name, asset);",
    "            }",
    "            for (const name of names) {",
    "              const asset = remoteByName.get(name);",
    "              if (!asset) throw new Error(`Remote asset missing after upload: ${name}`);",
    "              const localSize = fs.statSync(path.join(assetsRoot, name)).size;",
    "              if (asset.size !== localSize) throw new Error(`Remote asset size differs from candidate: ${name}`);",
    "            }",
    "            if ([...remoteByName.keys()].sort().some((name, index) => name !== names[index])) {",
    "              throw new Error(`Remote asset names differ from candidate set`);",
    "            }",
    "            for (const name of names) {",
    "              const asset = remoteByName.get(name);",
    "              let localBytes = fs.readFileSync(path.join(assetsRoot, name));",
    "              const download = await github.request('GET /repos/{owner}/{repo}/releases/assets/{asset_id}', {",
    "                ...context.repo,",
    "                asset_id: asset.id,",
    "                headers: { accept: 'application/octet-stream' },",
    "              });",
    "              let remoteBytes = Buffer.from(download.data);",
    "              if (remoteBytes.length !== localBytes.length || !remoteBytes.equals(localBytes)) {",
    "                throw new Error(`Remote bytes differ from immutable candidate: ${name}`);",
    "              }",
    "              localBytes = undefined;",
    "              remoteBytes = undefined;",
    "            }",
    "            core.info(`Byte-matched all ${names.length} staged assets on release ${releaseId} to the immutable candidate`);",
  ],
];
const actualStagingSteps = workflowStepBlocks(stagingJob).map(normalizeWorkflowStep);
const expectedStagingCreateStep = expectedStagingSteps[3];
const expectedStagingUploadByteBindStep = expectedStagingSteps[4];
const stagingCreateSteps = actualStagingSteps.filter(
  (step) => step[0] === expectedStagingCreateStep[0],
);
const stagingUploadByteBindSteps = actualStagingSteps.filter(
  (step) => step[0] === expectedStagingUploadByteBindStep[0],
);
if (
  stagingCreateSteps.length !== 1 ||
  JSON.stringify(stagingCreateSteps[0]) !== JSON.stringify(expectedStagingCreateStep)
) {
  failures.push(
    "release.yml: stage-draft create/update step body drifted from the exact duplicate-rejecting release-ID sequence",
  );
}
if (
  stagingUploadByteBindSteps.length !== 1 ||
  JSON.stringify(stagingUploadByteBindSteps[0]) !==
    JSON.stringify(expectedStagingUploadByteBindStep)
) {
  failures.push(
    "release.yml: stage-draft upload/byte-bind step body drifted from the exact numeric release-ID upload/list/download sequence",
  );
}
if (JSON.stringify(actualStagingSteps) !== JSON.stringify(expectedStagingSteps)) {
  failures.push(
    "release.yml: stage-draft must keep the exact ordered canonical five-step staging set ending with Upload and byte-bind immutable candidate assets by exact release ID",
  );
}
const expectedStagingJob = normalizeWorkflowJobBlock(
  [expectedStagingJobHeader, ...expectedStagingSteps.map((step) => step.join("\n"))].join("\n"),
);
if (normalizeWorkflowJobBlock(stagingJob) !== expectedStagingJob) {
  failures.push(
    "release.yml: stage-draft job drifted from the exact protected staging job contract",
  );
}
const stagingCreateScript = stagingCreateSteps[0]?.join("\n") ?? "";
const stagingUploadScript = stagingUploadByteBindSteps[0]?.join("\n") ?? "";

const uploadReleaseIdBindings = [
  "RELEASE_ID: ${{ steps.release.outputs.result }}",
  "const releaseId = Number(process.env.RELEASE_ID);",
  "release_id: releaseId",
  "asset_id: asset.id",
];
for (const fragment of uploadReleaseIdBindings) {
  if (!stagingUploadScript.includes(fragment)) {
    failures.push(
      "release.yml: stage-draft upload/list/download must consume the same numeric release ID from the create/update step",
    );
    break;
  }
}
if (
  (stagingUploadScript.match(/release_id:\s*releaseId/g) || []).length < 2 ||
  !stagingUploadScript.includes("uploadReleaseAsset") ||
  !stagingUploadScript.includes("listReleaseAssets") ||
  !stagingUploadScript.includes("GET /repos/{owner}/{repo}/releases/assets/{asset_id}")
) {
  failures.push(
    "release.yml: stage-draft upload, list, and download operations must all bind to the same numeric release ID",
  );
}
if (
  /release_id:\s*(?!releaseId\b)/.test(
    stagingUploadScript.replace(/release_id:\s*releaseId/g, ""),
  ) ||
  /tag_name:\s*|\$\{\{\s*needs\.verify-release\.outputs\.tag_name/.test(stagingUploadScript)
) {
  failures.push(
    "release.yml: stage-draft upload/byte-bind must not fall back to tag-resolved release mutation",
  );
}
const controllerPreflightCaller = workflowJobBlock(releaseWorkflow, "controller-preflight");
const expectedControllerPreflightCaller = [
  "  controller-preflight:",
  "    name: Controller Preflight Gate",
  "    permissions:",
  "      contents: write",
  "    uses: ./.github/workflows/release-controller-preflight.yml",
].join("\n");
if (
  normalizeWorkflowJobBlock(controllerPreflightCaller) !== `${expectedControllerPreflightCaller}\n`
) {
  failures.push(
    "release.yml: controller-preflight caller drifted from the exact reusable-workflow contents: write gate",
  );
}
if (!/^    permissions:\n      contents: write\n    uses:/m.test(controllerPreflightCaller)) {
  failures.push(
    "release.yml: controller-preflight caller must grant exactly contents: write and no broader permissions",
  );
}
if (
  /permissions:[\s\S]*?(actions|checks|deployments|id-token|issues|packages|pages|pull-requests|repository-projects|security-events|statuses):/m.test(
    controllerPreflightCaller,
  )
) {
  failures.push(
    "release.yml: controller-preflight caller must not grant permissions beyond contents: write",
  );
}
const verifyReleaseJob = workflowJobBlock(releaseWorkflow, "verify-release");
if (!/^    needs:\s*controller-preflight\s*$/m.test(verifyReleaseJob)) {
  failures.push(
    "release.yml: verify-release must need controller-preflight so no verify/CLI/native/sign/assembly/stage/publish work starts without preflight",
  );
}
if (/(?:github\.rest\.repos\.)?getReleaseByTag\s*\(/.test(stagingCreateScript)) {
  failures.push("release.yml: stage-draft must not use getReleaseByTag");
}
if (!/const RELEASE_LIST_VISIBILITY_ATTEMPTS = 15;/.test(stagingCreateScript)) {
  failures.push("release.yml: stage-draft must keep RELEASE_LIST_VISIBILITY_ATTEMPTS = 15");
}
if (!/const RELEASE_LIST_VISIBILITY_DELAY_MS = 2000;/.test(stagingCreateScript)) {
  failures.push("release.yml: stage-draft must keep RELEASE_LIST_VISIBILITY_DELAY_MS = 2000");
}
if (!/await getExactRelease\(releaseId\);/.test(stagingCreateScript)) {
  failures.push(
    "release.yml: stage-draft must validate the selected draft through exact getRelease before asset mutation",
  );
}
if (!/await awaitExactTagReleaseVisibility\(tag, releaseId\);/.test(stagingCreateScript)) {
  failures.push(
    "release.yml: stage-draft must await bounded exact-tag list visibility before asset mutation",
  );
}
if (/while\s*\((?!object\.type === 'tag')/.test(stagingCreateScript)) {
  failures.push(
    "release.yml: stage-draft must not use unbounded while polling for list visibility",
  );
}
if (
  /if \(exact\.length === 0\)[\s\S]{0,200}continue/.test(stagingCreateScript) ||
  /exact\.length\s*>\s*1[\s\S]{0,120}await sleep/.test(stagingCreateScript)
) {
  failures.push(
    "release.yml: stage-draft must retry list visibility only for count == 0 and fail contradictions immediately",
  );
}
if (
  /exact\.length\s*>\s*1[\s\S]{0,80}await sleep/.test(stagingCreateScript) ||
  /entry\.id\s*!==\s*expectedReleaseId[\s\S]{0,80}await sleep/.test(stagingCreateScript) ||
  /entry\.draft\s*!==\s*true[\s\S]{0,80}await sleep/.test(stagingCreateScript)
) {
  failures.push(
    "release.yml: stage-draft must not sleep/retry after duplicate, wrong-ID, or non-draft list contradictions",
  );
}
if (/request\.retries|octokit.*retry|retry\s*:\s*\{/.test(stagingCreateScript)) {
  failures.push("release.yml: stage-draft must not enable generic Octokit retry for visibility");
}

const expectedPreflightWorkflowHeader = [
  "name: Release Controller Preflight",
  "",
  "on:",
  "  workflow_call:",
  "  workflow_dispatch:",
  "",
  "permissions: {}",
  "",
  "concurrency:",
  "  group: release-controller-preflight-${{ github.repository }}",
  "  cancel-in-progress: false",
  "",
  "jobs:",
].join("\n");
if (!preflightWorkflow.startsWith(`${expectedPreflightWorkflowHeader}\n`)) {
  failures.push(
    "release-controller-preflight.yml: workflow header drifted from exact workflow_call/dispatch, empty top-level permissions, and concurrency contract",
  );
}
const preflightJob = workflowJobBlock(preflightWorkflow, "controller-preflight");
const expectedPreflightJobHeader = [
  "  controller-preflight:",
  "    name: Live Controller Preflight",
  "    runs-on: ubuntu-22.04",
  "    environment: release-staging",
  "    permissions:",
  "      contents: write",
  "    steps:",
  "      # No checkout: a write-token job must never execute repository code.",
].join("\n");
if (!preflightJob.startsWith(`${expectedPreflightJobHeader}\n`)) {
  failures.push(
    "release-controller-preflight.yml: protected job header drifted from exact release-staging contents: write contract",
  );
}
const preflightJobsSection = preflightWorkflow.split(/^jobs:\s*$/m)[1] ?? "";
const preflightJobNames = [...preflightJobsSection.matchAll(/^  ([a-zA-Z0-9_-]+):\s*$/gm)].map(
  (match) => match[1],
);
if (preflightJobNames.length !== 1 || preflightJobNames[0] !== "controller-preflight") {
  failures.push(
    "release-controller-preflight.yml: must contain exactly one job named controller-preflight",
  );
}
for (const [pattern, message] of [
  [/actions\/checkout@/, "preflight write-token job must not checkout repository code"],
  [/scripts\//, "preflight write-token job must not execute checked-out repository scripts"],
  [
    /release-assets\.mjs/,
    "preflight write-token job must not invoke tag-controlled release tooling",
  ],
  [/(?:github\.rest\.repos\.)?getReleaseByTag\s*\(/, "preflight must not use getReleaseByTag"],
  [/repos\.updateRelease/, "preflight must not update releases beyond create/get/list/delete"],
  [/draft:\s*false/, "preflight must never publish a release"],
  [
    /git\.createRef|git\.updateRef|git\.deleteRef|createRef\(|deleteRef\(/,
    "preflight must never mutate a git ref",
  ],
  [/while\s*\(/, "preflight must not use unbounded while polling"], // preflight has no tag-peel while
  [
    /request\.retries|octokit.*retry|retry\s*:\s*\{/,
    "preflight must not enable generic Octokit retry",
  ],
]) {
  if (pattern.test(preflightJob)) failures.push(`release-controller-preflight.yml: ${message}`);
}
if (!/^    permissions:\n      contents: write\n/m.test(preflightJob)) {
  failures.push("release-controller-preflight.yml: called job must grant exactly contents: write");
}
if (
  /permissions:[\s\S]*?(actions|checks|deployments|id-token|issues|packages|pages|pull-requests|repository-projects|security-events|statuses):/m.test(
    preflightJob,
  )
) {
  failures.push(
    "release-controller-preflight.yml: called job must not grant permissions beyond contents: write",
  );
}
const preflightRequiredFragments = [
  "const RELEASE_LIST_VISIBILITY_ATTEMPTS = 15;",
  "const RELEASE_LIST_VISIBILITY_DELAY_MS = 2000;",
  "const syntheticTag = `junban-controller-preflight-${repositoryId}-${context.runId}-${context.runAttempt}`;",
  "const marker = `JUNBAN_CONTROLLER_PREFLIGHT:${repositoryId}:${context.runId}:${context.runAttempt}`;",
  "await assertSyntheticRefAbsent(syntheticTag, 'before create');",
  "if (existing.length !== 0) {",
  "const created = (await github.rest.repos.createRelease({",
  "retainedCreateReleaseId = created.id;",
  "await getExactRelease(retainedCreateReleaseId, syntheticTag, marker);",
  "await awaitExactTagReleaseVisibility(syntheticTag, retainedCreateReleaseId);",
  "if (!Number.isSafeInteger(retainedCreateReleaseId) || retainedCreateReleaseId <= 0) {",
  "Marker/tag match is not ownership authority; delete nothing.",
  "await github.rest.repos.deleteRelease({",
  "release_id: retainedCreateReleaseId,",
  "await awaitExactTagReleaseAbsence(syntheticTag, retainedCreateReleaseId);",
  "await assertSyntheticRefAbsent(syntheticTag, 'after cleanup');",
  "if (primaryError && cleanupError) {",
  "if (cleanupError) throw cleanupError;",
  "if (primaryError) throw primaryError;",
];
for (const fragment of preflightRequiredFragments) {
  if (!preflightJob.includes(fragment)) {
    failures.push(
      "release-controller-preflight.yml: job body drifted from the exact retained-ID create/get/visibility/cleanup contract",
    );
    break;
  }
}
if (
  /deleteRelease[\s\S]{0,200}diagnostic/.test(preflightJob) ||
  (/listExactTagReleases\(syntheticTag\)[\s\S]{0,300}deleteRelease/.test(preflightJob) &&
    !/retainedCreateReleaseId/.test(preflightJob))
) {
  failures.push(
    "release-controller-preflight.yml: cleanup must not delete from marker/tag diagnostics without retained create-response ID",
  );
}
if (
  !/if \(!Number\.isSafeInteger\(retainedCreateReleaseId\) \|\| retainedCreateReleaseId <= 0\) \{/.test(
    preflightJob,
  )
) {
  failures.push(
    "release-controller-preflight.yml: cleanup must require a retained positive create-response release ID",
  );
}
if (
  /await github\.rest\.repos\.deleteRelease\([\s\S]*?\}\)[\s\S]*?await getExactRelease\(retainedCreateReleaseId/.test(
    preflightJob,
  )
) {
  failures.push(
    "release-controller-preflight.yml: cleanup must exact-get validate before deleteRelease",
  );
}
// Ensure delete only appears after getExactRelease in cleanup branch by requiring both ordered fragments.
{
  const cleanupStart = preflightJob.indexOf("let cleanupError = null;");
  const deleteIndex = preflightJob.indexOf("await github.rest.repos.deleteRelease({");
  const cleanupGetIndex = preflightJob.indexOf(
    "const selected = await getExactRelease(retainedCreateReleaseId, syntheticTag, marker);",
  );
  if (
    cleanupStart === -1 ||
    deleteIndex === -1 ||
    cleanupGetIndex === -1 ||
    deleteIndex < cleanupGetIndex
  ) {
    failures.push(
      "release-controller-preflight.yml: cleanup must exact-get validate the retained create ID before deleteRelease",
    );
  }
  const cleanupRegion =
    cleanupStart === -1 || deleteIndex === -1 ? "" : preflightJob.slice(cleanupStart, deleteIndex);
  if (
    !cleanupRegion.includes(
      "if (!Number.isSafeInteger(retainedCreateReleaseId) || retainedCreateReleaseId <= 0) {",
    ) ||
    /if\s*\(\s*false\s*\)/.test(cleanupRegion) ||
    cleanupRegion.includes("deleteRelease")
  ) {
    failures.push(
      "release-controller-preflight.yml: cleanup must require a retained positive create-response release ID and must not delete from diagnostics",
    );
  }
  if ((preflightJob.match(/await github\.rest\.repos\.deleteRelease\(/g) || []).length !== 1) {
    failures.push(
      "release-controller-preflight.yml: cleanup must delete at most one release and only through retained create-response authority",
    );
  }
  const assetGuardIndex = preflightJob.indexOf("Refusing cleanup of asset-bearing release");
  if (assetGuardIndex === -1 || assetGuardIndex > deleteIndex) {
    failures.push(
      "release-controller-preflight.yml: cleanup must refuse asset-bearing drafts before deleteRelease",
    );
  }
  if (!cleanupRegion.includes("Marker/tag match is not ownership authority; delete nothing.")) {
    failures.push(
      "release-controller-preflight.yml: cleanup must keep fail-closed diagnostic wording when create-response authority is absent",
    );
  }
}

const publicationSteps = publicationJob.match(/^      - [a-zA-Z][a-zA-Z0-9_-]*:/gm) ?? [];
if (publicationSteps.length !== 1) {
  failures.push(
    "release.yml: protected publication must contain exactly one step so verification and draft:false have no inter-step gap",
  );
}
if (!/const remotePath = path\.join\(approvedAssets, name\)/.test(publicationJob)) {
  failures.push("release.yml: publication attestations must target re-downloaded approved assets");
}
if (/attestation[^\n]*candidate\//.test(publicationJob)) {
  failures.push(
    "release.yml: publication must not verify provenance only against candidate copies",
  );
}
for (const [pattern, message] of [
  [
    /actions\/download-artifact@/,
    "publication candidate download must remain inside the single protected step",
  ],
  [/^      - run:/m, "publication must not add a separate shell step"],
]) {
  if (pattern.test(publicationJob)) failures.push(`release.yml: ${message}`);
}
const provenanceIndex = publicationJob.indexOf("'attestation', 'verify', remotePath");
const freshnessIndex = publicationJob.indexOf(
  "// These conditional reads are the final operations before PATCH.",
);
const publishIndex = publicationJob.indexOf("PATCH /repos/{owner}/{repo}/releases/{release_id}");
if (provenanceIndex === -1 || freshnessIndex <= provenanceIndex || publishIndex <= freshnessIndex) {
  failures.push(
    "release.yml: remote provenance, final conditional freshness checks, and draft:false must remain ordered in one publication step",
  );
}

const releaseConfig = JSON.parse(
  fs.readFileSync(path.join(root, "src-tauri", "tauri.release.conf.json"), "utf8"),
);
if (releaseConfig.build?.beforeBuildCommand !== "") {
  failures.push("src-tauri/tauri.release.conf.json: beforeBuildCommand must be disabled");
}
if (releaseConfig.build?.beforeBundleCommand !== "") {
  failures.push("src-tauri/tauri.release.conf.json: beforeBundleCommand must be disabled");
}

let inJobs = false;
let currentJob = "";
let currentStep = "";
let currentJobUsesSigningEnvironment = false;
const secretSteps = new Set([
  "Sign and notarize the prebuilt app, then assemble final macOS payloads",
  "Authenticode-sign only final prebuilt Windows installers",
  "Verify Windows Authenticode signatures",
  "Generate detached Tauri updater signatures after all OS byte changes",
]);
for (const [index, line] of releaseWorkflow.split(/\r?\n/).entries()) {
  if (line === "jobs:") {
    inJobs = true;
    continue;
  }
  const job = inJobs ? line.match(/^  ([a-zA-Z0-9_-]+):\s*$/) : null;
  if (job) {
    currentJob = job[1];
    currentStep = "";
    currentJobUsesSigningEnvironment = false;
  }
  const step = line.match(/^      - name:\s*(.+?)\s*$/);
  if (step) currentStep = step[1];
  if (/^    environment: release-signing\s*$/.test(line)) currentJobUsesSigningEnvironment = true;
  if (line.includes("${{ secrets.") && currentJob !== "sign-desktop") {
    failures.push(
      `release.yml:${index + 1}: secret reference is outside the protected desktop signing job`,
    );
  }
  if (line.includes("${{ secrets.") && !currentJobUsesSigningEnvironment) {
    failures.push(
      `release.yml:${index + 1}: signing secret is referenced before a protected environment is declared`,
    );
  }
  if (line.includes("${{ secrets.") && !secretSteps.has(currentStep)) {
    failures.push(
      `release.yml:${index + 1}: signing secret is outside a narrowly audited signer step`,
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
