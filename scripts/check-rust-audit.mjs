#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const policyPath = path.join(root, "src-tauri", "audit-allowlist.json");
const policy = JSON.parse(fs.readFileSync(policyPath, "utf8"));
const inputIndex = process.argv.indexOf("--json");
let reportText;

if (inputIndex !== -1) {
  const input = process.argv[inputIndex + 1];
  if (!input) throw new Error("--json requires a path");
  reportText = fs.readFileSync(path.resolve(input), "utf8");
} else {
  const result = spawnSync("cargo", ["audit", "--json"], {
    cwd: path.join(root, "src-tauri"),
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });
  reportText = result.stdout;
  if (!reportText.trim()) {
    console.error(result.stderr);
    throw new Error("cargo audit did not return a JSON report");
  }
}

const report = JSON.parse(reportText);
if (report.vulnerabilities?.count > 0) {
  const ids = report.vulnerabilities.list.map((entry) => entry.advisory.id).join(", ");
  throw new Error(`Rust vulnerabilities are release-blocking: ${ids}`);
}

const today = new Date().toISOString().slice(0, 10);
for (const field of [
  "schemaVersion",
  "owner",
  "checkedAt",
  "nextReview",
  "expiresAt",
  "upgradePolicy",
]) {
  if (!policy[field]) throw new Error(`Audit policy is missing ${field}`);
}
if (policy.schemaVersion !== 1)
  throw new Error(`Unsupported audit policy schema: ${policy.schemaVersion}`);
if (policy.nextReview < today)
  throw new Error(`Rust warning review is overdue (${policy.nextReview})`);
if (policy.expiresAt < today)
  throw new Error(`Rust warning allowlist expired (${policy.expiresAt})`);
if (!Array.isArray(policy.warnings) || policy.warnings.length === 0) {
  throw new Error("Rust warning allowlist is empty");
}

const actual = Object.entries(report.warnings ?? {}).flatMap(([kind, entries]) =>
  entries.map((entry) => ({
    key: `${entry.advisory.id}|${entry.package.name}|${entry.package.version}|${kind}`,
    advisory: entry.advisory.id,
    package: entry.package.name,
    version: entry.package.version,
    kind,
  })),
);
const allowed = new Map();
for (const entry of policy.warnings) {
  for (const field of [
    "advisory",
    "package",
    "version",
    "kind",
    "dependencyPath",
    "impact",
    "reachability",
    "checkedVersions",
    "upgradeTrigger",
  ]) {
    if (!entry[field] || (typeof entry[field] === "string" && !entry[field].trim())) {
      throw new Error(`Allowlist entry ${entry.advisory ?? "<unknown>"} is missing ${field}`);
    }
  }
  if (!entry.advisory.startsWith("RUSTSEC-"))
    throw new Error(`Invalid advisory ID: ${entry.advisory}`);
  const key = `${entry.advisory}|${entry.package}|${entry.version}|${entry.kind}`;
  if (allowed.has(key)) throw new Error(`Duplicate Rust warning allowlist entry: ${key}`);
  allowed.set(key, entry);
}

const unexpected = actual.filter((entry) => !allowed.has(entry.key));
const stale = [...allowed.keys()].filter((key) => !actual.some((entry) => entry.key === key));
if (unexpected.length > 0) {
  throw new Error(
    `Unreviewed Rust audit warnings: ${unexpected.map((entry) => entry.key).join(", ")}`,
  );
}
if (stale.length > 0) {
  throw new Error(`Stale Rust audit allowlist entries (remove or re-triage): ${stale.join(", ")}`);
}

console.log(
  `Rust audit passed: 0 vulnerabilities; ${actual.length} individually reviewed warnings; policy expires ${policy.expiresAt}.`,
);
