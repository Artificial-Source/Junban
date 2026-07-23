import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "scripts/release-assets.mjs");
const VERSION = "1.2.3";
const temporaryDirectories: string[] = [];

function temporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-release-assets-"));
  temporaryDirectories.push(directory);
  return directory;
}

function run(args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8" });
}

function writeFile(file: string, content = `artifact:${path.basename(file)}\n`): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function writeSignedArtifact(directory: string, name: string): void {
  writeFile(path.join(directory, name));
  writeFile(path.join(directory, `${name}.sig`), `signature:${name}\n`);
}

function writeStageFixture(input: string): void {
  for (const name of [
    `Junban_${VERSION}_amd64.AppImage`,
    `Junban_${VERSION}_amd64.deb`,
    `Junban-${VERSION}-1.x86_64.rpm`,
    `Junban_${VERSION}_aarch64.app.tar.gz`,
    `Junban_${VERSION}_x64.app.tar.gz`,
    `Junban_${VERSION}_x64_en-US.msi`,
    `Junban_${VERSION}_x64-setup.exe`,
    `Junban_${VERSION}_arm64_en-US.msi`,
    `Junban_${VERSION}_arm64-setup.exe`,
  ]) {
    writeSignedArtifact(input, name);
  }
  for (const name of [`Junban_${VERSION}_aarch64.dmg`, `Junban_${VERSION}_x64.dmg`]) {
    writeFile(path.join(input, name));
  }
  writeFile(path.join(input, "junban-cli.tgz"), "cli\n");
  writeFile(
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

function stage(input: string, output: string, notes: string) {
  return run([
    "stage",
    "--input",
    input,
    "--output",
    output,
    "--repository",
    "Artificial-Source/Junban",
    "--tag",
    `v${VERSION}`,
    "--version",
    VERSION,
    "--pub-date",
    "2026-07-12T00:00:00Z",
    "--notes-file",
    notes,
  ]);
}

function rewriteChecksum(directory: string, name: string): void {
  const digest = crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(directory, name)))
    .digest("hex");
  const manifest = path.join(directory, "SHA256SUMS");
  const lines = fs.readFileSync(manifest, "utf8").split("\n");
  fs.writeFileSync(
    manifest,
    lines.map((line) => (line.endsWith(`  ${name}`) ? `${digest}  ${name}` : line)).join("\n"),
  );
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("release asset collection", () => {
  it("collects only exact Tauri v2 bundle outputs and ignores Cargo executable decoys", () => {
    const root = temporaryDirectory();
    const target = path.join(root, "target");
    const output = path.join(root, "output");
    const msi = `Junban_${VERSION}_x64_en-US.msi`;
    const nsis = `Junban_${VERSION}_x64-setup.exe`;
    const bundle = path.join(target, "x86_64-pc-windows-msvc", "release", "bundle");
    writeSignedArtifact(path.join(bundle, "msi"), msi);
    writeSignedArtifact(path.join(bundle, "nsis"), nsis);

    writeFile(path.join(bundle, "..", "asf-junban.exe"), "cargo binary decoy\n");
    writeFile(path.join(bundle, "..", "examples", "example.exe"), "example decoy\n");
    writeFile(path.join(bundle, "nsis", "helper.exe"), "bundle decoy\n");
    writeFile(
      path.join(bundle, "nsis", `Junban_${VERSION}_x64-setup.nsis.zip`),
      "legacy updater decoy\n",
    );

    const result = run([
      "collect",
      "--input",
      target,
      "--output",
      output,
      "--platform",
      "windows-x86_64",
      "--version",
      VERSION,
    ]);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(fs.readdirSync(output).sort()).toEqual([msi, `${msi}.sig`, nsis, `${nsis}.sig`].sort());
  });

  it("collects direct Linux updater payloads rather than legacy archives", () => {
    const root = temporaryDirectory();
    const target = path.join(root, "target");
    const output = path.join(root, "output");
    const expected = [
      [`appimage`, `Junban_${VERSION}_amd64.AppImage`],
      [`deb`, `Junban_${VERSION}_amd64.deb`],
      [`rpm`, `Junban-${VERSION}-1.x86_64.rpm`],
    ];
    for (const [bundle, name] of expected) {
      const directory = path.join(target, "x86_64-unknown-linux-gnu", "release", "bundle", bundle);
      writeSignedArtifact(directory, name);
      writeSignedArtifact(directory, `${name}.tar.gz`);
    }

    const result = run([
      "collect",
      "--input",
      target,
      "--output",
      output,
      "--platform",
      "linux-x86_64",
      "--version",
      VERSION,
    ]);
    expect(result.status).toBe(0);
    expect(fs.readdirSync(output).sort()).toEqual(
      expected.flatMap(([, name]) => [name, `${name}.sig`]).sort(),
    );
  });

  it("collects and checksum-seals unsigned installers without accepting signatures", () => {
    const root = temporaryDirectory();
    const target = path.join(root, "target");
    const output = path.join(root, "output");
    const msi = `Junban_${VERSION}_x64_en-US.msi`;
    const nsis = `Junban_${VERSION}_x64-setup.exe`;
    const bundle = path.join(target, "x86_64-pc-windows-msvc", "release", "bundle");
    writeSignedArtifact(path.join(bundle, "msi"), msi);
    writeSignedArtifact(path.join(bundle, "nsis"), nsis);

    expect(
      run([
        "collect-unsigned",
        "--input",
        target,
        "--output",
        output,
        "--platform",
        "windows-x86_64",
        "--version",
        VERSION,
      ]).status,
    ).toBe(0);
    expect(fs.readdirSync(output).sort()).toEqual([msi, nsis].sort());

    writeFile(path.join(output, "tauri-signer", "tauri.js"), "audited signer\n");
    expect(run(["seal-unsigned", "--directory", output]).status).toBe(0);
    const manifest = fs.readFileSync(path.join(output, "UNSIGNED_SHA256SUMS"), "utf8");
    expect(manifest).toMatch(new RegExp(`^[0-9a-f]{64}  ${msi}$`, "m"));
    expect(manifest).toMatch(/^[0-9a-f]{64}\x20{2}tauri-signer\/tauri\.js$/m);
    expect(manifest).not.toContain(".sig");
  });

  it("collects and architecture-labels actual macOS updater archives", () => {
    const root = temporaryDirectory();
    const target = path.join(root, "target");
    const output = path.join(root, "output");
    const bundle = path.join(target, "aarch64-apple-darwin", "release", "bundle");
    writeFile(path.join(bundle, "dmg", `Junban_${VERSION}_aarch64.dmg`));
    writeSignedArtifact(path.join(bundle, "macos"), "Junban.app.tar.gz");

    const result = run([
      "collect",
      "--input",
      target,
      "--output",
      output,
      "--platform",
      "macos-aarch64",
      "--version",
      VERSION,
    ]);
    expect(result.status).toBe(0);
    expect(fs.readdirSync(output).sort()).toEqual(
      [
        `Junban_${VERSION}_aarch64.dmg`,
        `Junban_${VERSION}_aarch64.app.tar.gz`,
        `Junban_${VERSION}_aarch64.app.tar.gz.sig`,
      ].sort(),
    );
  });
});

describe("release asset staging", () => {
  it("generates deterministic checksums and only real static Tauri updater targets", () => {
    const root = temporaryDirectory();
    const input = path.join(root, "input");
    const outputA = path.join(root, "output-a");
    const outputB = path.join(root, "output-b");
    const notes = path.join(root, "notes.md");
    writeStageFixture(input);
    fs.writeFileSync(notes, "Release notes\n");

    const first = stage(input, outputA, notes);
    const second = stage(input, outputB, notes);
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(second.status).toBe(0);
    expect(fs.readFileSync(path.join(outputA, "SHA256SUMS"), "utf8")).toBe(
      fs.readFileSync(path.join(outputB, "SHA256SUMS"), "utf8"),
    );

    const latest = JSON.parse(fs.readFileSync(path.join(outputA, "latest.json"), "utf8"));
    const expectedTargetAssets: Record<string, string> = {
      "darwin-aarch64": `Junban_${VERSION}_aarch64.app.tar.gz`,
      "darwin-aarch64-app": `Junban_${VERSION}_aarch64.app.tar.gz`,
      "darwin-x86_64": `Junban_${VERSION}_x64.app.tar.gz`,
      "darwin-x86_64-app": `Junban_${VERSION}_x64.app.tar.gz`,
      "linux-x86_64-appimage": `Junban_${VERSION}_amd64.AppImage`,
      "linux-x86_64-deb": `Junban_${VERSION}_amd64.deb`,
      "linux-x86_64-rpm": `Junban-${VERSION}-1.x86_64.rpm`,
      "windows-x86_64-msi": `Junban_${VERSION}_x64_en-US.msi`,
      "windows-x86_64-nsis": `Junban_${VERSION}_x64-setup.exe`,
      "windows-aarch64-msi": `Junban_${VERSION}_arm64_en-US.msi`,
      "windows-aarch64-nsis": `Junban_${VERSION}_arm64-setup.exe`,
    };
    expect(Object.keys(latest.platforms).sort()).toEqual(Object.keys(expectedTargetAssets).sort());
    expect(latest.platforms).not.toHaveProperty("linux-x86_64");
    expect(latest.platforms).not.toHaveProperty("windows-x86_64");
    for (const [target, assetName] of Object.entries(expectedTargetAssets)) {
      const entry = latest.platforms[target];
      expect(decodeURIComponent(new URL(entry.url).pathname.split("/").at(-1))).toBe(assetName);
      expect(entry.signature).toBe(
        fs.readFileSync(path.join(outputA, `${assetName}.sig`), "utf8").trim(),
      );
    }
    expect(run(["verify", "--directory", outputA]).status).toBe(0);
  });

  it("rejects legacy v1-compatible updater archives in place of direct v2 artifacts", () => {
    const root = temporaryDirectory();
    const input = path.join(root, "input");
    const output = path.join(root, "output");
    const notes = path.join(root, "notes.md");
    writeStageFixture(input);
    fs.writeFileSync(notes, "Release notes\n");
    fs.rmSync(path.join(input, `Junban_${VERSION}_x64_en-US.msi.sig`));
    writeSignedArtifact(input, `Junban_${VERSION}_x64_en-US.msi.zip`);

    const result = stage(input, output, notes);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `Updater target windows-x86_64-msi has no signature: Junban_${VERSION}_x64_en-US.msi.sig`,
    );
  });

  it("rejects updater targets rebound to a different signed installer", () => {
    const root = temporaryDirectory();
    const input = path.join(root, "input");
    const output = path.join(root, "output");
    const notes = path.join(root, "notes.md");
    writeStageFixture(input);
    fs.writeFileSync(notes, "Release notes\n");
    expect(stage(input, output, notes).status).toBe(0);

    const latestFile = path.join(output, "latest.json");
    const latest = JSON.parse(fs.readFileSync(latestFile, "utf8"));
    latest.platforms["windows-x86_64-nsis"] = latest.platforms["windows-x86_64-msi"];
    fs.writeFileSync(latestFile, `${JSON.stringify(latest, null, 2)}\n`);
    rewriteChecksum(output, "latest.json");

    const result = run(["verify", "--directory", output]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `latest.json target windows-x86_64-nsis must reference Junban_${VERSION}_x64-setup.exe`,
    );
  });

  it("rejects an artifact changed after checksums were generated", () => {
    const root = temporaryDirectory();
    const input = path.join(root, "input");
    const output = path.join(root, "output");
    const notes = path.join(root, "notes.md");
    writeStageFixture(input);
    fs.writeFileSync(notes, "Release notes\n");
    expect(stage(input, output, notes).status).toBe(0);
    fs.appendFileSync(path.join(output, "junban-cli.tgz"), "tampered");
    const result = run(["verify", "--directory", output]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Checksum mismatch: junban-cli.tgz");
  });

  it("detects binary and checksum replacement against the immutable candidate", () => {
    const root = temporaryDirectory();
    const input = path.join(root, "input");
    const candidate = path.join(root, "candidate");
    const mutableDraft = path.join(root, "mutable-draft");
    const notes = path.join(root, "notes.md");
    writeStageFixture(input);
    fs.writeFileSync(notes, "Release notes\n");
    expect(stage(input, candidate, notes).status).toBe(0);
    fs.cpSync(candidate, mutableDraft, { recursive: true });

    fs.writeFileSync(path.join(mutableDraft, "junban-cli.tgz"), "collaborator replacement\n");
    rewriteChecksum(mutableDraft, "junban-cli.tgz");
    expect(run(["verify", "--directory", mutableDraft]).status).toBe(0);

    const result = run(["compare", "--expected", candidate, "--actual", mutableDraft]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Release bytes differ from immutable candidate");
  });
});
