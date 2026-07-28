import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const CI_WORKFLOW = path.join(ROOT, ".github", "workflows", "ci.yml");

const CHECKOUT = "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1";
const PNPM_SETUP =
  "      - uses: pnpm/action-setup@0ebf47130e4866e96fce0953f49152a61190b271 # v6.0.9";
const SETUP_NODE =
  "      - uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0";

function workflowJobBlock(workflow: string, name: string): string {
  const match = workflow.match(
    new RegExp(`^  ${name}:\\n([\\s\\S]*?)(?=^  [a-zA-Z0-9_-]+:\\n|(?![\\s\\S]))`, "m"),
  );
  return match?.[0] ?? "";
}

function workflowStepBlocks(jobBlock: string): string[][] {
  const lines = jobBlock.split(/\r?\n/);
  const stepsIndex = lines.findIndex((line) => /^ {4}steps:\s*$/.test(line));
  const scan = stepsIndex === -1 ? lines : lines.slice(stepsIndex + 1);
  const steps: string[][] = [];
  let step: string[] | undefined;
  for (const line of scan) {
    if (/^ {4}[a-zA-Z0-9_-]+:/.test(line)) break;
    if (line.startsWith("      - ")) {
      if (step) steps.push(step);
      step = [line];
    } else if (step) {
      step.push(line);
    }
  }
  if (step) steps.push(step);
  return steps.map((entries) => {
    while (entries.at(-1) === "") entries.pop();
    return entries;
  });
}

describe("Linux native desktop runtime CI job", () => {
  const workflow = fs.readFileSync(CI_WORKFLOW, "utf8");
  const job = workflowJobBlock(workflow, "linux-native-desktop-runtime-smoke");
  const steps = workflowStepBlocks(job);

  it("exposes the exact secretless ordinary CI job on ubuntu-24.04 with read-only contents", () => {
    expect(job).toMatch(/^ {2}linux-native-desktop-runtime-smoke:\n/m);
    expect(job).toMatch(/^ {4}name: Linux Native Desktop Runtime Smoke$/m);
    expect(job).toMatch(/^ {4}runs-on: ubuntu-24\.04$/m);
    expect(job).toMatch(/^ {4}permissions:\n {6}contents: read\n {4}steps:$/m);
    expect(job).not.toMatch(/permissions:[\s\S]*write/m);
    expect(job).not.toContain("rust-toolchain");
    expect(job).not.toContain("cargo ");
  });

  it("keeps the exact pinned Node setup and ordered Linux staged-runtime gate sequence", () => {
    const expectedSteps = [
      [CHECKOUT, "        with:", "          persist-credentials: false"],
      [PNPM_SETUP],
      [
        SETUP_NODE,
        "        with:",
        "          node-version: 22.22.2",
        "          architecture: x64",
        "          cache: pnpm",
      ],
      ["      - run: pnpm install --frozen-lockfile"],
      ["      - run: pnpm build"],
      ["      - run: pnpm prepare:tauri-desktop-server --target x86_64-unknown-linux-gnu"],
      [
        "      - run: pnpm verify:tauri-sidecar",
        "        env:",
        "          TAURI_ENV_TARGET_TRIPLE: x86_64-unknown-linux-gnu",
      ],
      ["      - run: pnpm test:desktop-server"],
      ["      - run: pnpm test:unified-desktop-runtime"],
      ["      - run: pnpm test:packaged-runtime"],
    ];

    expect(steps).toEqual(expectedSteps);
  });
});
