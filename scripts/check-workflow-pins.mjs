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
    "name: unsigned-desktop-${{ matrix.artifact }}",
    2,
    "unsigned builds must be uploaded and downloaded as immutable same-run artifacts",
  ],
  [
    "digest-mismatch: error",
    3,
    "unsigned builds plus staging and publication candidates must fail on artifact digest mismatch",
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
    '"$VERIFIER" -Vm "$artifact" -x "$decoded_signature" -p minisign-verifier/updater.pub',
    1,
    "every final updater signature must be cryptographically verified with the tagged public key",
  ],
  [
    "Updater signature unexpectedly verified with the fixed wrong key",
    1,
    "updater verification must exercise and enforce the wrong-key failure invariant",
  ],
  [
    "a+UQxsG7nnTGVAAN3ewKKd7SrsiGOndHqUVlnr20rdCOu81Y5olzlRy+66QCkCa/4aCCuf3vYYAL8RyiQlMseA==",
    1,
    "the Linux Minisign verifier archive must have a reviewed SHA-512 integrity pin",
  ],
  [
    "moE5Nb/dOOO9oheBu9IGoWPb7OuqJ/QiTLUw8tTmvBotm3RmoVjqLXEW90YoNTr64IaKVS2MoXnib0vTZzeaCQ==",
    1,
    "the macOS Minisign verifier archive must have a reviewed SHA-512 integrity pin",
  ],
  [
    "g2fWok5X9h729ISALsdva51FOJ6uSrXbDRJpazQ7uptGS3IdZQsM+mOMk+jsO3KVsbXI28BChNciovDJPxhXjA==",
    1,
    "the Windows Minisign verifier archive must have a reviewed SHA-512 integrity pin",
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
    2,
    "staging and publication must download the immutable candidate by artifact ID",
  ],
  [
    "digest-mismatch: error",
    2,
    "candidate artifact digest mismatch must fail during staging and publication",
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
    "python3 - candidate/release-assets",
    2,
    "staging and publication must compare the complete remote file set with fixed inline tooling",
  ],
  [
    'gh attestation verify "approved-assets/$name"',
    1,
    "publication must verify provenance against actual re-downloaded remote assets",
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
  const match = releaseWorkflow.match(
    new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:\\n|(?![\\s\\S]))`, "m"),
  );
  return match?.[0] ?? "";
}

const unsignedBuild = jobBlock("build-desktop-unsigned");
const signingJob = jobBlock("sign-desktop");
const stagingJob = jobBlock("stage-draft");
const publicationJob = jobBlock("publish");
if (!unsignedBuild) failures.push("release.yml: missing secretless build-desktop-unsigned job");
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
if (!/approved-assets\/\$name/.test(publicationJob)) {
  failures.push("release.yml: publication attestations must target re-downloaded approved assets");
}
if (/gh attestation verify\s+"?candidate\//.test(publicationJob)) {
  failures.push(
    "release.yml: publication must not verify provenance only against candidate copies",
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
