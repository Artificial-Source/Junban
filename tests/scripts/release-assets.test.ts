import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "scripts/release-assets.mjs");
const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-release-assets-"));
  temporaryDirectories.push(directory);
  return directory;
}

function run(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });
}

function writeFixture(input: string): void {
  const files = [
    "Junban_1.2.3_amd64.AppImage",
    "Junban_1.2.3_amd64.deb",
    "Junban-1.2.3-1.x86_64.rpm",
    "Junban_1.2.3_aarch64.dmg",
    "Junban_1.2.3_x64.dmg",
    "Junban_1.2.3_aarch64.app.tar.gz",
    "Junban_1.2.3_x64.app.tar.gz",
    "Junban_1.2.3_x64_en-US.msi",
    "Junban_1.2.3_x64-setup.exe",
    "Junban_1.2.3_amd64.AppImage.tar.gz",
    "Junban_1.2.3_amd64.deb.tar.gz",
    "Junban-1.2.3-1.x86_64.rpm.tar.gz",
    "Junban_1.2.3_x64_en-US.msi.zip",
    "Junban_1.2.3_x64-setup.nsis.zip",
  ];
  fs.mkdirSync(input, { recursive: true });
  for (const name of files) fs.writeFileSync(path.join(input, name), `artifact:${name}\n`);
  for (const name of files.filter((name) =>
    /(?:app|AppImage|deb|rpm)\.tar\.gz$|(?:msi|nsis)\.zip$/.test(name),
  )) {
    fs.writeFileSync(path.join(input, `${name}.sig`), `signature:${name}\n`);
  }
  fs.writeFileSync(path.join(input, "junban-cli.tgz"), "cli\n");
  fs.writeFileSync(
    path.join(input, "junban.spdx.json"),
    JSON.stringify({
      spdxVersion: "SPDX-2.3",
      packages: [
        {
          name: "typescript-package",
          externalRefs: [{ referenceType: "purl", referenceLocator: "pkg:npm/example@1.0.0" }],
        },
        {
          name: "rust-package",
          externalRefs: [{ referenceType: "purl", referenceLocator: "pkg:cargo/example@1.0.0" }],
        },
      ],
    }),
  );
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("release asset staging", () => {
  it("generates deterministic checksums and complete updater metadata", () => {
    const root = temporaryDirectory();
    const input = path.join(root, "input");
    const outputA = path.join(root, "output-a");
    const outputB = path.join(root, "output-b");
    const notes = path.join(root, "notes.md");
    writeFixture(input);
    fs.writeFileSync(notes, "Release notes\n");
    const options = [
      "--input",
      input,
      "--repository",
      "Artificial-Source/Junban",
      "--tag",
      "v1.2.3",
      "--version",
      "1.2.3",
      "--pub-date",
      "2026-07-12T00:00:00Z",
      "--notes-file",
      notes,
    ];

    const first = run(["stage", ...options, "--output", outputA]);
    const second = run(["stage", ...options, "--output", outputB]);
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(fs.readFileSync(path.join(outputA, "SHA256SUMS"), "utf8")).toBe(
      fs.readFileSync(path.join(outputB, "SHA256SUMS"), "utf8"),
    );

    const latest = JSON.parse(fs.readFileSync(path.join(outputA, "latest.json"), "utf8"));
    expect(Object.keys(latest.platforms)).toHaveLength(11);
    expect(latest.platforms["windows-x86_64"].url).toContain(".msi.zip");
    expect(run(["verify", "--directory", outputA]).status).toBe(0);
  });

  it("rejects an artifact changed after checksums were generated", () => {
    const root = temporaryDirectory();
    const input = path.join(root, "input");
    const output = path.join(root, "output");
    const notes = path.join(root, "notes.md");
    writeFixture(input);
    fs.writeFileSync(notes, "Release notes\n");
    expect(
      run([
        "stage",
        "--input",
        input,
        "--output",
        output,
        "--repository",
        "Artificial-Source/Junban",
        "--tag",
        "v1.2.3",
        "--version",
        "1.2.3",
        "--pub-date",
        "2026-07-12T00:00:00Z",
        "--notes-file",
        notes,
      ]).status,
    ).toBe(0);
    fs.appendFileSync(path.join(output, "junban-cli.tgz"), "tampered");
    const result = run(["verify", "--directory", output]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Checksum mismatch: junban-cli.tgz");
  });
});
