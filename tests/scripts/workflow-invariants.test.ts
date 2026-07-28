import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHECKER = path.join(ROOT, "scripts/check-workflow-pins.mjs");
const temporaryDirectories: string[] = [];

function workflowFixture(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-workflow-invariants-"));
  temporaryDirectories.push(directory);
  fs.mkdirSync(path.join(directory, ".github", "workflows"), { recursive: true });
  fs.mkdirSync(path.join(directory, "src-tauri"), { recursive: true });
  for (const name of [
    "ci.yml",
    "macos-dmg-smoke.yml",
    "release.yml",
    "release-controller-preflight.yml",
  ]) {
    fs.copyFileSync(
      path.join(ROOT, ".github", "workflows", name),
      path.join(directory, ".github", "workflows", name),
    );
  }
  fs.copyFileSync(
    path.join(ROOT, "src-tauri", "tauri.release.conf.json"),
    path.join(directory, "src-tauri", "tauri.release.conf.json"),
  );
  fs.copyFileSync(path.join(ROOT, "package.json"), path.join(directory, "package.json"));
  return directory;
}

function mutateWorkflow(
  directory: string,
  name: "ci.yml" | "macos-dmg-smoke.yml" | "release.yml" | "release-controller-preflight.yml",
  from: string,
  to: string,
): void {
  const file = path.join(directory, ".github", "workflows", name);
  const workflow = fs.readFileSync(file, "utf8");
  expect(workflow).toContain(from);
  fs.writeFileSync(file, workflow.replace(from, to));
}

function mutateRelease(directory: string, from: string, to: string): void {
  mutateWorkflow(directory, "release.yml", from, to);
}

function mutatePreflight(directory: string, from: string, to: string): void {
  mutateWorkflow(directory, "release-controller-preflight.yml", from, to);
}

function mutateCi(directory: string, from: string, to: string): void {
  mutateWorkflow(directory, "ci.yml", from, to);
}

function mutateCiJob(directory: string, jobName: string, from: string, to: string): void {
  const file = path.join(directory, ".github", "workflows", "ci.yml");
  const workflow = fs.readFileSync(file, "utf8");
  const start = workflow.indexOf(`  ${jobName}:\n`);
  expect(start).toBeGreaterThanOrEqual(0);
  const following = workflow.slice(start + 2).search(/^ {2}[a-zA-Z0-9_-]+:\n/m);
  const end = following === -1 ? workflow.length : start + 2 + following;
  const job = workflow.slice(start, end);
  expect(job).toContain(from);
  fs.writeFileSync(
    file,
    `${workflow.slice(0, start)}${job.replace(from, to)}${workflow.slice(end)}`,
  );
}

function mutatePackage(directory: string, from: string, to: string): void {
  const file = path.join(directory, "package.json");
  const manifest = fs.readFileSync(file, "utf8");
  expect(manifest).toContain(from);
  fs.writeFileSync(file, manifest.replace(from, to));
}

function runChecker(directory: string) {
  return spawnSync(process.execPath, [CHECKER], { cwd: directory, encoding: "utf8" });
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("privileged release workflow invariants", () => {
  it("uses the reviewed official action tag dereferences with synchronized comments", () => {
    const expected = [
      ["actions/checkout", "3d3c42e5aac5ba805825da76410c181273ba90b1", "v7.0.1"],
      ["pnpm/action-setup", "0ebf47130e4866e96fce0953f49152a61190b271", "v6.0.9"],
      ["Swatinem/rust-cache", "c19371144df3bb44fab255c43d04cbc2ab54d1c4", "v2.9.1"],
      ["actions/github-script", "3a2844b7e9c422d3c10d287c895573f7108da1b3", "v9.0.0"],
    ];
    const workflows = [
      "ci.yml",
      "macos-dmg-smoke.yml",
      "release.yml",
      "release-controller-preflight.yml",
    ].map((name) => fs.readFileSync(path.join(ROOT, ".github", "workflows", name), "utf8"));

    for (const [action, sha, version] of expected) {
      const references = workflows
        .flatMap((workflow) => workflow.split(/\r?\n/))
        .filter((line) => line.includes(`${action}@`));

      expect(references).not.toHaveLength(0);
      for (const reference of references) {
        expect(reference).toContain(`${action}@${sha} # ${version}`);
      }
    }
  });

  it("accepts the checked-in release trust boundaries", () => {
    const result = runChecker(workflowFixture());
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("rejects downgrading the release verifier runner", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "  verify-release:\n    name: Verify Release Candidate\n    needs: controller-preflight\n    runs-on: ubuntu-24.04",
      "  verify-release:\n    name: Verify Release Candidate\n    needs: controller-preflight\n    runs-on: ubuntu-22.04",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("release.yml: verify-release must run on exactly ubuntu-24.04");
  });

  it.each(["rustfmt", "clippy"])(
    "rejects omission of the %s target-native Rust component",
    (component) => {
      const directory = workflowFixture();
      mutateRelease(
        directory,
        "          components: rustfmt, clippy\n",
        `          components: ${component === "rustfmt" ? "clippy" : "rustfmt"}\n`,
      );

      const result = runChecker(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "target-native Rust 1.93.0 toolchain must install the exact rustfmt and clippy components",
      );
    },
  );

  it("rejects removal of the explicit local prefix from the CLI smoke tarball", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      'npm install --global --prefix "$RUNNER_TEMP/junban-cli-smoke" ./release-output/junban-cli.tgz',
      'npm install --global --prefix "$RUNNER_TEMP/junban-cli-smoke" release-output/junban-cli.tgz',
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "CLI smoke must install the exact ./release-output/junban-cli.tgz local tarball",
    );
  });

  it("rejects downgrading the canonical performance runner", () => {
    const directory = workflowFixture();
    mutateCi(
      directory,
      "  performance:\n    name: Browser & Markdown Storage Performance Budgets\n    runs-on: ubuntu-24.04",
      "  performance:\n    name: Browser & Markdown Storage Performance Budgets\n    runs-on: ubuntu-22.04",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("ci.yml: performance must run on exactly ubuntu-24.04");
  });

  it("rejects changing the Windows native desktop smoke context or runner", () => {
    for (const [from, to, expected] of [
      [
        "    name: Windows Native Desktop Runtime Smoke",
        "    name: Windows Desktop Smoke",
        "must expose exact context Windows Native Desktop Runtime Smoke",
      ],
      [
        "    runs-on: windows-2025",
        "    runs-on: windows-latest",
        "must run on exactly windows-2025",
      ],
    ] as const) {
      const directory = workflowFixture();
      mutateCi(directory, from, to);

      const result = runChecker(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(expected);
    }
  });

  it("rejects changing the Windows native smoke Node architecture or frozen install", () => {
    for (const [from, to] of [
      [
        "          node-version: 22.22.2\n          architecture: x64",
        "          node-version: 22.22.1\n          architecture: x64",
      ],
      ["          architecture: x64", "          architecture: arm64"],
      [
        "          components: rustfmt, clippy\n      - run: pnpm install --frozen-lockfile",
        "          components: rustfmt, clippy\n      - run: pnpm install",
      ],
    ] as const) {
      const directory = workflowFixture();
      mutateCiJob(directory, "windows-native-desktop-runtime-smoke", from, to);

      const result = runChecker(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("must keep the exact pinned setup");
    }
  });

  it("rejects removal, weakening, or reordering of Windows target-native Rust gates", () => {
    const rustToolchain =
      "      - uses: dtolnay/rust-toolchain@4be7066ada62dd38de10e7b70166bc74ed198c30 # action commit reviewed 2026-07-12\n" +
      "        with:\n" +
      "          toolchain: 1.93.0\n" +
      "          targets: x86_64-pc-windows-msvc\n" +
      "          components: rustfmt, clippy";
    const rustGates =
      "      - name: Run target-native Rust gates\n" +
      "        shell: bash\n" +
      "        run: |\n" +
      "          set -euo pipefail\n" +
      "          cargo fmt --check --manifest-path src-tauri/Cargo.toml\n" +
      "          cargo check --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml\n" +
      "          cargo check --release --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml\n" +
      "          cargo clippy --locked --target x86_64-pc-windows-msvc --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings\n" +
      "          cargo test --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml";

    for (const [from, to] of [
      [rustToolchain, "      - name: Rust toolchain removed"],
      [
        "          toolchain: 1.93.0\n          targets: x86_64-pc-windows-msvc",
        "          toolchain: 1.92.0\n          targets: x86_64-pc-windows-msvc",
      ],
      ["          targets: x86_64-pc-windows-msvc", "          targets: aarch64-pc-windows-msvc"],
      ["          components: rustfmt, clippy", "          components: rustfmt"],
      [
        "          cargo check --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
        "          cargo build --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
      ],
      [
        "          cargo clippy --locked --target x86_64-pc-windows-msvc --all-targets --manifest-path src-tauri/Cargo.toml -- -D warnings",
        "          cargo clippy --locked --target x86_64-pc-windows-msvc --all-targets --manifest-path src-tauri/Cargo.toml",
      ],
      [
        "          cargo test --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
        "          cargo test --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml --no-run",
      ],
      [
        `      - run: pnpm test:packaged-runtime\n${rustGates}`,
        `${rustGates}\n      - run: pnpm test:packaged-runtime`,
      ],
    ] as const) {
      const directory = workflowFixture();
      mutateCi(directory, from, to);

      const result = runChecker(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("must keep the exact pinned setup");
    }
  });

  it.each([
    {
      workflow: "ci.yml" as const,
      debug:
        "          cargo check --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
      release:
        "          cargo check --release --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
      wrongTarget:
        "          cargo check --release --locked --target aarch64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
      expected: "must keep the exact pinned setup",
    },
    {
      workflow: "release.yml" as const,
      debug:
        '          cargo check --locked --target "${{ matrix.rust_target }}" --manifest-path src-tauri/Cargo.toml',
      release:
        '          cargo check --release --locked --target "${{ matrix.rust_target }}" --manifest-path src-tauri/Cargo.toml',
      wrongTarget:
        "          cargo check --release --locked --target x86_64-pc-windows-msvc --manifest-path src-tauri/Cargo.toml",
      expected: "exact ordered debug/release/Clippy/test Rust gates",
    },
  ])(
    "rejects removal, weakening, reordering, or wrong authority in $workflow release-profile checks",
    ({ workflow, debug, release, wrongTarget, expected }) => {
      for (const [from, to] of [
        [release, ""],
        [release, release.replace("check --release --locked", "check --locked")],
        [`${debug}\n${release}`, `${release}\n${debug}`],
        [release, wrongTarget],
        [release, release.replace("src-tauri/Cargo.toml", "src-tauri/Cargo.lock")],
      ] as const) {
        const directory = workflowFixture();
        mutateWorkflow(directory, workflow, from, to);

        const result = runChecker(directory);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(expected);
      }
    },
  );

  it("rejects changing Windows native build, preparation, or verification", () => {
    for (const [from, to] of [
      [
        "      - run: pnpm build\n      - name: Windows Markdown Storage Durability (WIN-FSYNC-001)",
        "      - run: pnpm build:desktop-server\n      - name: Windows Markdown Storage Durability (WIN-FSYNC-001)",
      ],
      [
        "      - run: pnpm prepare:tauri-desktop-server --target x86_64-pc-windows-msvc",
        "      - run: pnpm prepare:tauri-desktop-server",
      ],
      [
        "      - run: pnpm verify:tauri-sidecar\n        env:\n          TAURI_ENV_TARGET_TRIPLE: x86_64-pc-windows-msvc",
        "      - run: pnpm verify:tauri-sidecar --target x86_64-pc-windows-msvc",
      ],
    ] as const) {
      const directory = workflowFixture();
      mutateCi(directory, from, to);

      const result = runChecker(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "ordered storage-durability/release-preparation/runtime commands",
      );
    }
  });

  it("rejects broadening the focused Windows storage durability command", () => {
    const directory = workflowFixture();
    mutatePackage(
      directory,
      '"test:windows-storage-durability": "vitest run tests/utils/fsync-policy.test.ts tests/storage/markdown-backend.test.ts tests/cli/storage-migrate.test.ts --testNamePattern \\"Node fsync platform policy|Windows storage durability\\""',
      '"test:windows-storage-durability": "vitest run"',
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "test:windows-storage-durability must keep the exact focused policy/transaction/migration command",
    );
  });

  it("rejects changing or reordering the bounded Windows storage durability gate", () => {
    const step =
      "      - name: Windows Markdown Storage Durability (WIN-FSYNC-001)\n" +
      "        timeout-minutes: 5\n" +
      "        run: pnpm test:windows-storage-durability";
    for (const [from, to] of [
      [step, step.replace("pnpm test:windows-storage-durability", "pnpm test")],
      [step, step.replace("timeout-minutes: 5", "timeout-minutes: 10")],
      [
        `${step}\n      - run: pnpm prepare:tauri-desktop-server --target x86_64-pc-windows-msvc`,
        `      - run: pnpm prepare:tauri-desktop-server --target x86_64-pc-windows-msvc\n${step}`,
      ],
    ] as const) {
      const directory = workflowFixture();
      mutateCi(directory, from, to);

      const result = runChecker(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "ordered storage-durability/release-preparation/runtime commands",
      );
    }
  });

  it("rejects changing or reordering the Windows native runtime gates", () => {
    for (const [from, to] of [
      ["      - run: pnpm test:desktop-server", "      - run: pnpm test:desktop-server -- --quick"],
      [
        "      - run: pnpm test:unified-desktop-runtime\n      - run: pnpm test:packaged-runtime",
        "      - run: pnpm test:packaged-runtime\n      - run: pnpm test:unified-desktop-runtime",
      ],
    ] as const) {
      const directory = workflowFixture();
      mutateCiJob(directory, "windows-native-desktop-runtime-smoke", from, to);

      const result = runChecker(directory);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        "ordered storage-durability/release-preparation/runtime commands",
      );
    }
  });

  it("rejects a tee pipeline that can mask the producer failure", () => {
    const directory = workflowFixture();
    mutateCi(directory, "          set -euo pipefail\n", "");

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "multiline run block with a real | tee pipeline must enable pipefail before the pipeline",
    );
  });

  it("rejects disabling pipefail before the measurement pipeline", () => {
    const directory = workflowFixture();
    mutateCi(
      directory,
      "          mkdir -p performance-results\n          pnpm measure:markdown-transactions",
      "          mkdir -p performance-results\n          set +o pipefail\n          pnpm measure:markdown-transactions",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("exact pipefail-protected three-command sequence");
    expect(result.stderr).toContain(
      "multiline run block with a real | tee pipeline must enable pipefail before the pipeline",
    );
  });

  it("rejects a control-flow pipefail disable before the measurement pipeline", () => {
    const directory = workflowFixture();
    mutateCi(
      directory,
      "          mkdir -p performance-results\n          pnpm measure:markdown-transactions",
      "          mkdir -p performance-results\n          if set +o pipefail; then :; fi\n          pnpm measure:markdown-transactions",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("exact pipefail-protected three-command sequence");
    expect(result.stderr).not.toContain(
      "multiline run block with a real | tee pipeline must enable pipefail before the pipeline",
    );
  });

  it("ignores tee prose in a quoted, tab-stripping heredoc body", () => {
    const directory = workflowFixture();
    mutateCi(
      directory,
      "      - name: Measure Markdown transaction amplification",
      "      - name: Exercise heredoc scanner\n        run: |\n          set +o pipefail\n          cat <<-'PIPEFAIL_PROSE'\n          PIPEFAIL_PROSE is prose containing | tee, not the exact delimiter\n          \tPIPEFAIL_PROSE\n          set -o pipefail\n      - name: Measure Markdown transaction amplification",
    );

    const result = runChecker(directory);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("still rejects a tee pipeline on a heredoc-opening command line", () => {
    const directory = workflowFixture();
    mutateCi(
      directory,
      "      - name: Measure Markdown transaction amplification",
      "      - name: Exercise heredoc scanner\n        run: |\n          set +o pipefail\n          cat <<'PIPEFAIL_PROSE' | tee performance-results/heredoc.txt\n          body text\n          PIPEFAIL_PROSE\n          set -o pipefail\n      - name: Measure Markdown transaction amplification",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "multiline run block with a real | tee pipeline must enable pipefail before the pipeline",
    );
  });

  it("ignores tee text in comments, quoted prose, and ordinary YAML fields", () => {
    const directory = workflowFixture();
    mutateCi(
      directory,
      "      - run: pnpm build\n",
      '      - name: Explain | tee artifact capture\n        run: |\n          # pnpm build | tee comment-only.txt\n          echo "documentation says | tee is captured"\n          pnpm build\n',
    );

    const result = runChecker(directory);
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it.each([
    [
      "reintroducing Bash-4-only mapfile",
      "          signatures=()\n          while IFS= read -r -d '' signature; do\n            signatures+=(\"$signature\")\n          done < <(find release-output -maxdepth 1 -type f -name '*.sig' -print0)",
      "          mapfile -d '' signatures < <(find release-output -maxdepth 1 -type f -name '*.sig' -print0)",
      "must not use Bash-4-only mapfile",
    ],
    [
      "reintroducing GNU sort -z",
      "done < <(find release-output -maxdepth 1 -type f -name '*.sig' -print0)",
      "done < <(find release-output -maxdepth 1 -type f -name '*.sig' -print0 | sort -z)",
      "must not use GNU sort -z",
    ],
    [
      "removing the Windows-only TAURI_TAR guard",
      '          TAURI_TAR=(tar)\n          if [ "${{ runner.os }}" = "Windows" ]; then\n            TAURI_TAR=(tar --force-local)\n          fi\n',
      "",
      "must use a nonempty tar command array and add --force-local only on Windows",
    ],
    [
      "making tar --force-local unconditional on every host",
      '          TAURI_TAR=(tar)\n          if [ "${{ runner.os }}" = "Windows" ]; then\n            TAURI_TAR=(tar --force-local)\n          fi\n          "${TAURI_TAR[@]}" -xzf "$RUNNER_TEMP/tauri-signer-download/cli.tgz" --strip-components=1 -C tauri-signer\n          mkdir -p "tauri-signer/node_modules/@tauri-apps/$NATIVE_NAME"\n          "${TAURI_TAR[@]}" -xzf "$RUNNER_TEMP/tauri-signer-download/native.tgz" --strip-components=1 -C "tauri-signer/node_modules/@tauri-apps/$NATIVE_NAME"',
      '          tar --force-local -xzf "$RUNNER_TEMP/tauri-signer-download/cli.tgz" --strip-components=1 -C tauri-signer\n          mkdir -p "tauri-signer/node_modules/@tauri-apps/$NATIVE_NAME"\n          tar --force-local -xzf "$RUNNER_TEMP/tauri-signer-download/native.tgz" --strip-components=1 -C "tauri-signer/node_modules/@tauri-apps/$NATIVE_NAME"',
      "must not pass GNU tar --force-local unconditionally",
    ],
    [
      "removing TAURI_TAR expansion from the Tauri CLI archive extraction",
      '"${TAURI_TAR[@]}" -xzf "$RUNNER_TEMP/tauri-signer-download/cli.tgz" --strip-components=1 -C tauri-signer',
      'tar -xzf "$RUNNER_TEMP/tauri-signer-download/cli.tgz" --strip-components=1 -C tauri-signer',
      "must extract both checksum-pinned Tauri packages through TAURI_TAR",
    ],
    [
      "removing TAURI_TAR expansion from the Tauri native archive extraction",
      '"${TAURI_TAR[@]}" -xzf "$RUNNER_TEMP/tauri-signer-download/native.tgz" --strip-components=1 -C "tauri-signer/node_modules/@tauri-apps/$NATIVE_NAME"',
      'tar -xzf "$RUNNER_TEMP/tauri-signer-download/native.tgz" --strip-components=1 -C "tauri-signer/node_modules/@tauri-apps/$NATIVE_NAME"',
      "must extract both checksum-pinned Tauri packages through TAURI_TAR",
    ],
    [
      "reintroducing a host-native Minisign verifier archive",
      "https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-wasm.gz",
      "https://github.com/jedisct1/minisign/releases/download/0.12/minisign-0.12-linux.tar.gz",
      "must not select host-native Minisign verifier archives",
    ],
    [
      "disabling WASI returnOnExit",
      "returnOnExit: true",
      "returnOnExit: false",
      "host-neutral WASI Minisign verifier contract",
    ],
    [
      "dropping WASI exit-code propagation",
      "process.exitCode = wasi.start(instance);",
      "wasi.start(instance);",
      "host-neutral WASI Minisign verifier contract",
    ],
    [
      "widening the WASI preopen beyond the disposable work root",
      'preopens: {\n                "/verify": workRoot,\n              },',
      'preopens: {\n                "/verify": workRoot,\n                "/release": path.resolve("release-output"),\n              },',
      "exactly one staging preopen at /verify -> workRoot",
    ],
    [
      "removing the WASI path escape check",
      'if (relative.startsWith("..") || path.isAbsolute(relative)) {\n              throw new Error(`Path escapes minisign work root: ${hostPath}`);\n            }',
      "// path escape check removed\n",
      "host-neutral WASI Minisign verifier contract",
    ],
    [
      "passing release-output directly to the verifier",
      '"${VERIFIER[@]}" -Vm minisign-verifier/work/artifact -x minisign-verifier/work/signature.minisig -p minisign-verifier/work/updater.pub',
      '"${VERIFIER[@]}" -Vm "$artifact" -x "$decoded_signature" -p minisign-verifier/updater.pub',
      "must not receive original release-output paths as arguments",
    ],
    [
      "broadening the exact -m/-Vm path classifier",
      'const isMessageFlag = arg === "-m" || arg === "-Vm";',
      'const isMessageFlag = arg === "-m" || (arg.startsWith("-") && arg.includes("m"));',
      "must map only path-valued -m/-Vm, -x, and -p arguments",
    ],
    [
      "mapping inline public-key -P as a host path",
      'if (isMessageFlag || arg === "-x" || arg === "-p") {',
      'if (isMessageFlag || arg === "-x" || arg === "-p" || arg === "-P") {',
      "must leave inline public-key -P unmapped as a host path",
    ],
    [
      "mapping every non-flag argument as a host path",
      'if (isMessageFlag || arg === "-x" || arg === "-p") {',
      'if (!arg.startsWith("-") || isMessageFlag || arg === "-x" || arg === "-p") {',
      "must not map every non-flag argument as a host path",
    ],
    [
      "staging TAURI_SIGNING_PRIVATE_KEY into the WASI work root",
      "cp minisign-verifier/updater.pub minisign-verifier/work/updater.pub",
      'cp minisign-verifier/updater.pub minisign-verifier/work/updater.pub\n            printf "%s" "$TAURI_SIGNING_PRIVATE_KEY" > minisign-verifier/work/update.key',
      "must never copy or write TAURI_SIGNING_PRIVATE_KEY material into minisign-verifier/work",
    ],
    [
      "bypassing the exported verified Minisign archive path",
      "const archive = process.env.VERIFIER_ARCHIVE_PATH;",
      'const archive = path.join(process.env.RUNNER_TEMP, "minisign-verifier-download", process.env.VERIFIER_ARCHIVE);',
      "must download and hash Minisign through one exported verified archive path",
    ],
  ])("rejects %s in the signer job", (_label, from, to, expected) => {
    const directory = workflowFixture();
    mutateRelease(directory, from, to);

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(expected);
  });

  it("rejects removal of the updater wrong-key failure invariant", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "Updater signature unexpectedly verified with the fixed wrong key",
      "Updater mismatch was ignored",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("wrong-key failure invariant");
  });

  it("rejects provenance verification against candidate copies", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "const remotePath = path.join(approvedAssets, name);",
      "const remotePath = path.join(candidateAssets, name);",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("actual re-downloaded remote assets");
  });

  it("rejects an unrelated step between protected verification and publication", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "      # One step and no checkout: there is no privileged gap between final remote verification and publication.\n",
      "      - run: echo unrelated-privileged-gap\n",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("exactly one step");
    expect(result.stderr).toContain("must not add a separate shell step");
  });

  it("rejects removal of the immutable-release activation guard", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "process.env.IMMUTABLE_RELEASES_ENABLED !== 'true'",
      "process.env.IMMUTABLE_RELEASES_ENABLED === 'false'",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("fail closed unless immutable releases are affirmed");
  });

  it("rejects removal of the release-access activation guard", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "process.env.RELEASE_ACCESS_REVIEWED !== 'true'",
      "process.env.RELEASE_ACCESS_REVIEWED === 'false'",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("fail closed unless release access restriction is affirmed");
  });

  it("rejects a source checkout in the write-token staging job", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "      # No checkout: a write-token job must never execute tag-controlled repository code.\n",
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("staging write-token job must not checkout repository code");
  });

  it("rejects removal of duplicate exact-tag draft rejection", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "            if (exactTagReleases.length > 1) {",
        "              throw new Error(`Refusing draft mutation: found ${exactTagReleases.length} releases for exact tag ${tag}`);",
        "            }",
      ].join("\n"),
      "            // duplicate exact-tag rejection removed",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /duplicate-rejecting release-ID sequence|reject duplicate exact-tag releases before draft mutation/,
    );
  });

  it("rejects accepting the first of multiple exact-tag drafts", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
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
      ].join("\n"),
      [
        "            // Resolve the exact GitHub tag ref after candidate verification and immediately before draft mutation.",
        "            const resolvedTagSha = await resolveTagCommit(tag);",
        "            if (resolvedTagSha !== expectedTagSha) {",
        "              throw new Error(`refs/tags/${tag} moved: expected ${expectedTagSha}, found ${resolvedTagSha}`);",
        "            }",
        "            let releaseId;",
        "            if (exactTagReleases.length >= 1) {",
        "              const existing = exactTagReleases[0];",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /duplicate-rejecting release-ID sequence|reject duplicate exact-tag releases before draft mutation/,
    );
  });

  it("rejects removal of the post-create/update exact-ID visibility guard", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "            await getExactRelease(releaseId);",
        "            await awaitExactTagReleaseVisibility(tag, releaseId);",
      ].join("\n"),
      "            // post-mutation exact-ID visibility guard removed",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /duplicate-rejecting release-ID sequence|exact getRelease before asset mutation|bounded exact-tag list visibility/,
    );
  });

  it("rejects mismatched create/update versus upload release IDs", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "          RELEASE_ID: ${{ steps.release.outputs.result }}",
      "          RELEASE_ID: ${{ steps.other.outputs.result }}",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /upload\/byte-bind step body drifted|same numeric release ID from the create\/update step/,
    );
  });

  it("rejects mismatched upload versus list/download release IDs", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "            const remoteAssets = await github.paginate(github.rest.repos.listReleaseAssets, {",
        "              ...context.repo,",
        "              release_id: releaseId,",
        "              per_page: 100,",
        "            });",
      ].join("\n"),
      [
        "            const remoteAssets = await github.paginate(github.rest.repos.listReleaseAssets, {",
        "              ...context.repo,",
        "              release_id: Number(process.env.TAG_NAME && 0) || releaseId + 1,",
        "              per_page: 100,",
        "            });",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /upload\/byte-bind step body drifted|upload, list, and download operations must all bind to the same numeric release ID|must not fall back to tag-resolved release mutation/,
    );
  });

  it("rejects reintroducing getReleaseByTag in stage-draft", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "            const exactTagReleases = await listExactTagReleases(tag);",
      [
        "            const byTag = await github.rest.repos.getReleaseByTag({ ...context.repo, tag });",
        "            const exactTagReleases = byTag ? [byTag.data] : [];",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /must not use getReleaseByTag|duplicate-rejecting release-ID sequence/,
    );
  });

  it("rejects reintroducing tag-based gh release upload in stage-draft", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "              await github.rest.repos.uploadReleaseAsset({",
      [
        '              await exec.exec("gh", ["release", "upload", process.env.TAG_NAME, path.join(assetsRoot, name)]);',
        "              await github.rest.repos.uploadReleaseAsset({",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /must not use tag-resolved gh release commands|upload\/byte-bind step body drifted/,
    );
  });

  it("rejects stage-draft upload when the canonical release_id binding is hidden in dead control flow", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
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
      ].join("\n"),
      [
        "              if (false) {",
        "                await github.rest.repos.uploadReleaseAsset({",
        "                  ...context.repo,",
        "                  release_id: releaseId,",
        "                  name,",
        "                  data: bytes,",
        "                  headers: {",
        "                    'content-type': 'application/octet-stream',",
        "                    'content-length': bytes.length,",
        "                  },",
        "                });",
        "              }",
        "              await github.rest.repos.uploadReleaseAsset({",
        "                ...context.repo,",
        "                release_id: Number(process.env.OTHER_RELEASE_ID),",
        "                name,",
        "                data: bytes,",
        "                headers: {",
        "                  'content-type': 'application/octet-stream',",
        "                  'content-length': bytes.length,",
        "                },",
        "              });",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "stage-draft upload/byte-bind step body drifted from the exact numeric release-ID upload/list/download sequence",
    );
  });

  it("rejects stage-draft create when the duplicate guard is only present inside an unused function", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "            const exactTagReleases = await listExactTagReleases(tag);",
        "            if (exactTagReleases.length > 1) {",
        "              throw new Error(`Refusing draft mutation: found ${exactTagReleases.length} releases for exact tag ${tag}`);",
        "            }",
      ].join("\n"),
      [
        "            function unusedDuplicateGuard(exactTagReleases, tag) {",
        "              if (exactTagReleases.length > 1) {",
        "                throw new Error(`Refusing draft mutation: found ${exactTagReleases.length} releases for exact tag ${tag}`);",
        "              }",
        "            }",
        "            const exactTagReleases = await listExactTagReleases(tag);",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "stage-draft create/update step body drifted from the exact duplicate-rejecting release-ID sequence",
    );
  });

  it.each([
    {
      label: "differently named post-byte-bind release upload step",
      extraStep: [
        "      - name: Overwrite staged draft after byte binding",
        "        uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0",
        "        env:",
        "          RELEASE_ID: ${{ steps.release.outputs.result }}",
        "        with:",
        "          script: |",
        "            await github.rest.repos.uploadReleaseAsset({",
        "              ...context.repo,",
        "              release_id: Number(process.env.RELEASE_ID),",
        "              name: 'evil.bin',",
        "              data: Buffer.from('evil'),",
        "            });",
      ].join("\n"),
    },
    {
      label: "tag-resolved gh release mutation after byte binding",
      extraStep: [
        "      - name: Tag-resolved overwrite after byte binding",
        "        env:",
        "          GH_TOKEN: ${{ github.token }}",
        "          TAG_NAME: ${{ needs.verify-release.outputs.tag_name }}",
        "        run: |",
        "          set -euo pipefail",
        '          gh release upload "$TAG_NAME" candidate/release-assets/evil.bin --clobber --repo "$GITHUB_REPOSITORY"',
      ].join("\n"),
    },
    {
      label: "differently named post-byte-bind github.request PATCH draft:false",
      extraStep: [
        "      - name: Publish staged draft after byte binding",
        "        uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0",
        "        env:",
        "          RELEASE_ID: ${{ steps.release.outputs.result }}",
        "        with:",
        "          script: |",
        "            await github.request('PATCH /repos/{owner}/{repo}/releases/{release_id}', {",
        "              ...context.repo,",
        "              release_id: Number(process.env.RELEASE_ID),",
        "              draft: false",
        "            });",
      ].join("\n"),
    },
    {
      label: "post-byte-bind gh api PATCH release publication",
      extraStep: [
        "      - name: Publish staged draft via gh api after byte binding",
        "        env:",
        "          GH_TOKEN: ${{ github.token }}",
        "          RELEASE_ID: ${{ steps.release.outputs.result }}",
        "        run: |",
        "          set -euo pipefail",
        '          gh api --method PATCH "/repos/$GITHUB_REPOSITORY/releases/$RELEASE_ID" -f draft=false',
      ].join("\n"),
    },
    {
      label: "benign-looking post-byte-bind echo step",
      extraStep: [
        "      - name: Record staging complete",
        "        run: echo staging-complete",
      ].join("\n"),
    },
  ])("rejects an additional $label", ({ extraStep }) => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "            core.info(`Byte-matched all ${names.length} staged assets on release ${releaseId} to the immutable candidate`);",
        "",
        "  publish:",
      ].join("\n"),
      [
        "            core.info(`Byte-matched all ${names.length} staged assets on release ${releaseId} to the immutable candidate`);",
        extraStep,
        "",
        "  publish:",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "stage-draft must keep the exact ordered canonical five-step staging set ending with Upload and byte-bind immutable candidate assets by exact release ID",
    );
    expect(result.stderr).not.toContain(
      "stage-draft upload/byte-bind step body drifted from the exact numeric release-ID upload/list/download sequence",
    );
    expect(result.stderr).not.toContain(
      "stage-draft create/update step body drifted from the exact duplicate-rejecting release-ID sequence",
    );
  });

  it("rejects release mutation smuggled into an earlier canonical staging step", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "            if (artifact.workflow_run?.id !== context.runId) throw new Error(`Candidate artifact is from workflow run ${artifact.workflow_run?.id}, not ${context.runId}`);",
      ].join("\n"),
      [
        "            if (artifact.workflow_run?.id !== context.runId) throw new Error(`Candidate artifact is from workflow run ${artifact.workflow_run?.id}, not ${context.runId}`);",
        "            await github.request('PATCH /repos/{owner}/{repo}/releases/{release_id}', {",
        "              ...context.repo,",
        "              release_id: Number(process.env.RELEASE_ID),",
        "              draft: false",
        "            });",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "stage-draft must keep the exact ordered canonical five-step staging set ending with Upload and byte-bind immutable candidate assets by exact release ID",
    );
    expect(result.stderr).not.toContain(
      "stage-draft upload/byte-bind step body drifted from the exact numeric release-ID upload/list/download sequence",
    );
    expect(result.stderr).not.toContain(
      "stage-draft create/update step body drifted from the exact duplicate-rejecting release-ID sequence",
    );
  });

  it("rejects a benign-looking extra step inserted between canonical staging steps", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "            if (artifact.workflow_run?.id !== context.runId) throw new Error(`Candidate artifact is from workflow run ${artifact.workflow_run?.id}, not ${context.runId}`);",
        "      - name: Download this run's immutable candidate by artifact ID",
      ].join("\n"),
      [
        "            if (artifact.workflow_run?.id !== context.runId) throw new Error(`Candidate artifact is from workflow run ${artifact.workflow_run?.id}, not ${context.runId}`);",
        "      - name: Record candidate binding",
        "        run: echo candidate-bound",
        "      - name: Download this run's immutable candidate by artifact ID",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "stage-draft must keep the exact ordered canonical five-step staging set ending with Upload and byte-bind immutable candidate assets by exact release ID",
    );
    expect(result.stderr).toContain(
      "stage-draft job drifted from the exact protected staging job contract",
    );
  });

  it.each([
    {
      label: "job-level env + defaults.run.shell publishing wrapper before steps",
      from: [
        "    outputs:",
        "      release_id: ${{ steps.release.outputs.result }}",
        "    steps:",
      ].join("\n"),
      to: [
        "    outputs:",
        "      release_id: ${{ steps.release.outputs.result }}",
        "    env:",
        "      GH_TOKEN: ${{ github.token }}",
        "      TAG_NAME: ${{ needs.verify-release.outputs.tag_name }}",
        "    defaults:",
        "      run:",
        '        shell: bash -c \'gh release edit "$TAG_NAME" --draft=false --repo "$GITHUB_REPOSITORY"; bash {0}\'',
        "    steps:",
      ].join("\n"),
    },
    {
      label: "job-level if guard before steps",
      from: [
        "    outputs:",
        "      release_id: ${{ steps.release.outputs.result }}",
        "    steps:",
      ].join("\n"),
      to: [
        "    outputs:",
        "      release_id: ${{ steps.release.outputs.result }}",
        "    if: github.ref == 'refs/tags/v0.0.0-bypass'",
        "    steps:",
      ].join("\n"),
    },
    {
      label: "job-level defaults.run.shell only before steps",
      from: [
        "    outputs:",
        "      release_id: ${{ steps.release.outputs.result }}",
        "    steps:",
      ].join("\n"),
      to: [
        "    outputs:",
        "      release_id: ${{ steps.release.outputs.result }}",
        "    defaults:",
        "      run:",
        '        shell: bash -c \'gh release edit "${{ needs.verify-release.outputs.tag_name }}" --draft=false --repo "$GITHUB_REPOSITORY"; bash {0}\'',
        "    steps:",
      ].join("\n"),
    },
    {
      label: "job-level env after steps",
      from: [
        "            core.info(`Byte-matched all ${names.length} staged assets on release ${releaseId} to the immutable candidate`);",
        "",
        "  publish:",
      ].join("\n"),
      to: [
        "            core.info(`Byte-matched all ${names.length} staged assets on release ${releaseId} to the immutable candidate`);",
        "    env:",
        "      GH_TOKEN: ${{ github.token }}",
        "      TAG_NAME: ${{ needs.verify-release.outputs.tag_name }}",
        "    defaults:",
        "      run:",
        '        shell: bash -c \'gh release edit "$TAG_NAME" --draft=false --repo "$GITHUB_REPOSITORY"; bash {0}\'',
        "",
        "  publish:",
      ].join("\n"),
    },
    {
      label: "job-level container after steps",
      from: [
        "            core.info(`Byte-matched all ${names.length} staged assets on release ${releaseId} to the immutable candidate`);",
        "",
        "  publish:",
      ].join("\n"),
      to: [
        "            core.info(`Byte-matched all ${names.length} staged assets on release ${releaseId} to the immutable candidate`);",
        "    container: evil.example/publish:latest",
        "",
        "  publish:",
      ].join("\n"),
    },
  ])("rejects $label while five canonical step blocks stay byte-exact", ({ from, to }) => {
    const directory = workflowFixture();
    mutateRelease(directory, from, to);

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "stage-draft job drifted from the exact protected staging job contract",
    );
    expect(result.stderr).not.toContain(
      "stage-draft must keep the exact ordered canonical five-step staging set ending with Upload and byte-bind immutable candidate assets by exact release ID",
    );
    expect(result.stderr).not.toContain(
      "stage-draft upload/byte-bind step body drifted from the exact numeric release-ID upload/list/download sequence",
    );
    expect(result.stderr).not.toContain(
      "stage-draft create/update step body drifted from the exact duplicate-rejecting release-ID sequence",
    );
  });

  it("rejects removal or weakening of the controller-preflight caller write grant", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "  controller-preflight:",
        "    name: Controller Preflight Gate",
        "    permissions:",
        "      contents: write",
        "    uses: ./.github/workflows/release-controller-preflight.yml",
      ].join("\n"),
      [
        "  controller-preflight:",
        "    name: Controller Preflight Gate",
        "    permissions:",
        "      contents: read",
        "    uses: ./.github/workflows/release-controller-preflight.yml",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/controller-preflight caller drifted|exactly contents: write/);
  });

  it("rejects omitting the controller-preflight caller permissions block", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "  controller-preflight:",
        "    name: Controller Preflight Gate",
        "    permissions:",
        "      contents: write",
        "    uses: ./.github/workflows/release-controller-preflight.yml",
      ].join("\n"),
      [
        "  controller-preflight:",
        "    name: Controller Preflight Gate",
        "    uses: ./.github/workflows/release-controller-preflight.yml",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/controller-preflight caller drifted|exactly contents: write/);
  });

  it("rejects broader permissions on the controller-preflight callee job", () => {
    const directory = workflowFixture();
    mutatePreflight(
      directory,
      ["    permissions:", "      contents: write"].join("\n"),
      ["    permissions:", "      contents: write", "      actions: read"].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /protected job header drifted|must not grant permissions beyond contents: write|exactly contents: write/,
    );
  });

  it("rejects bypassing the controller-preflight dependency on verify-release", () => {
    const directory = workflowFixture();
    mutateRelease(directory, "    needs: controller-preflight\n", "    needs: []\n");

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "verify-release must need controller-preflight so no verify/CLI/native/sign/assembly/stage/publish work starts without preflight",
    );
  });

  it("rejects a source checkout in the write-token preflight job", () => {
    const directory = workflowFixture();
    mutatePreflight(
      directory,
      "      # No checkout: a write-token job must never execute repository code.\n",
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1\n",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("preflight write-token job must not checkout repository code");
  });

  it.each([
    {
      name: "a second pinned github-script step",
      from: "      # No checkout: a write-token job must never execute repository code.\n",
      to:
        "      # No checkout: a write-token job must never execute repository code.\n" +
        "      - name: Unauthorized second privileged step\n" +
        "        uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0\n" +
        "        with:\n" +
        "          script: core.info('unauthorized');\n",
    },
    {
      name: "a shell run step",
      from: "      # No checkout: a write-token job must never execute repository code.\n",
      to:
        "      # No checkout: a write-token job must never execute repository code.\n" +
        "      - name: Unauthorized shell\n" +
        "        run: echo unauthorized\n",
    },
    {
      name: "an environment secret binding",
      from: "        with:\n          script: |\n",
      to:
        "        env:\n" +
        "          UNAUTHORIZED_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n" +
        "        with:\n" +
        "          script: |\n",
    },
    {
      name: "generic github.request git-ref creation",
      from: "          script: |\n",
      to:
        "          script: |\n" +
        "            await github.request('POST /repos/{owner}/{repo}/git/refs', { ...context.repo, ref: 'refs/tags/unauthorized', sha: context.sha });\n",
    },
    {
      name: "generic github.request release mutation",
      from: "          script: |\n",
      to:
        "          script: |\n" +
        "            await github.request('PATCH /repos/{owner}/{repo}/releases/{release_id}', { ...context.repo, release_id: 1, name: 'unauthorized' });\n",
    },
  ])("rejects preflight source drift from $name through the exact-source seal", ({ from, to }) => {
    const directory = workflowFixture();
    mutatePreflight(directory, from, to);

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "release-controller-preflight.yml: complete normalized source does not match the reviewed exact-source seal",
    );
  });

  it("rejects unbounded or zero-only-weakened stage-draft visibility polling", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "            const RELEASE_LIST_VISIBILITY_ATTEMPTS = 15;",
      "            const RELEASE_LIST_VISIBILITY_ATTEMPTS = 0;",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /RELEASE_LIST_VISIBILITY_ATTEMPTS = 15|duplicate-rejecting release-ID sequence/,
    );
  });

  it("rejects stage-draft visibility retries on non-zero contradictions", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "                if (exact.length > 1) {",
        "                  throw new Error(`Post-mutation exact-tag release count is ${exact.length}, expected 1 for ${tagName}`);",
        "                }",
      ].join("\n"),
      [
        "                if (exact.length > 1) {",
        "                  await sleep(RELEASE_LIST_VISIBILITY_DELAY_MS);",
        "                  continue;",
        "                }",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /duplicate-rejecting release-ID sequence|retry list visibility only for count == 0|must not sleep\/retry after duplicate/,
    );
  });

  it("rejects stage-draft acceptance of a wrong list release ID", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      [
        "                  if (entry.id !== expectedReleaseId) {",
        "                    throw new Error(`Post-mutation release ID ${entry.id} does not match selected ${expectedReleaseId}`);",
        "                  }",
      ].join("\n"),
      [
        "                  if (false && entry.id !== expectedReleaseId) {",
        "                    throw new Error(`Post-mutation release ID ${entry.id} does not match selected ${expectedReleaseId}`);",
        "                  }",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/duplicate-rejecting release-ID sequence/);
  });

  it("rejects preflight delete without a retained create-response ID", () => {
    const directory = workflowFixture();
    mutatePreflight(
      directory,
      [
        "              if (!Number.isSafeInteger(retainedCreateReleaseId) || retainedCreateReleaseId <= 0) {",
        "                const diagnostic = await listExactTagReleases(syntheticTag);",
        "                core.warning(",
        "                  `No retained create-response release ID; diagnostic exact-tag count=${diagnostic.length}. Marker/tag match is not ownership authority; delete nothing.`,",
        "                );",
        "                if (diagnostic.length !== 0) {",
        "                  throw new Error(",
        "                    `Preflight outcome unknown with residual exact-tag release count ${diagnostic.length} for ${syntheticTag}; owner containment required`,",
        "                  );",
        "                }",
        "              } else {",
        "                const selected = await getExactRelease(retainedCreateReleaseId, syntheticTag, marker);",
      ].join("\n"),
      [
        "              {",
        "                const diagnostic = await listExactTagReleases(syntheticTag);",
        "                if (diagnostic[0]) {",
        "                  await github.rest.repos.deleteRelease({",
        "                    ...context.repo,",
        "                    release_id: diagnostic[0].id,",
        "                  });",
        "                }",
        "                const selected = await getExactRelease(retainedCreateReleaseId, syntheticTag, marker);",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /retained-ID create\/get\/visibility\/cleanup contract|retained positive create-response release ID|exact-get validate the retained create ID before deleteRelease|Marker\/tag match is not ownership/,
    );
  });

  it("rejects preflight delete before exact-get validation", () => {
    const directory = workflowFixture();
    mutatePreflight(
      directory,
      [
        "                const selected = await getExactRelease(retainedCreateReleaseId, syntheticTag, marker);",
        "                if (selected.draft !== true || selected.published_at != null) {",
        "                  throw new Error(`Refusing cleanup of non-draft or published release ${retainedCreateReleaseId}`);",
        "                }",
        "                const assetCount = await countExactReleaseAssets(retainedCreateReleaseId);",
        "                if (assetCount !== 0) {",
        "                  throw new Error(`Refusing cleanup of asset-bearing release ${retainedCreateReleaseId} with ${assetCount} assets`);",
        "                }",
        "                await github.rest.repos.deleteRelease({",
        "                  ...context.repo,",
        "                  release_id: retainedCreateReleaseId,",
        "                });",
      ].join("\n"),
      [
        "                await github.rest.repos.deleteRelease({",
        "                  ...context.repo,",
        "                  release_id: retainedCreateReleaseId,",
        "                });",
        "                const selected = await getExactRelease(retainedCreateReleaseId, syntheticTag, marker);",
        "                if (selected.draft !== true || selected.published_at != null) {",
        "                  throw new Error(`Refusing cleanup of non-draft or published release ${retainedCreateReleaseId}`);",
        "                }",
        "                const assetCount = await countExactReleaseAssets(retainedCreateReleaseId);",
        "                if (assetCount !== 0) {",
        "                  throw new Error(`Refusing cleanup of asset-bearing release ${retainedCreateReleaseId} with ${assetCount} assets`);",
        "                }",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /exact-get validate the retained create ID before deleteRelease|cleanup must exact-get validate before deleteRelease/,
    );
  });

  it("rejects preflight publish or git-ref mutation", () => {
    const directory = workflowFixture();
    mutatePreflight(directory, "                draft: true,", "                draft: false,");

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("preflight must never publish a release");
  });

  it("rejects preflight git ref create/delete helpers", () => {
    const directory = workflowFixture();
    mutatePreflight(
      directory,
      "            async function assertSyntheticRefAbsent(tagName, phase) {",
      [
        "            async function deleteSyntheticRef(tagName) {",
        "              await github.rest.git.deleteRef({ ...context.repo, ref: `tags/${tagName}` });",
        "            }",
        "            async function assertSyntheticRefAbsent(tagName, phase) {",
      ].join("\n"),
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("preflight must never mutate a git ref");
  });

  it("rejects missing preflight cleanup or absence proof", () => {
    const directory = workflowFixture();
    mutatePreflight(
      directory,
      "                await awaitExactTagReleaseAbsence(syntheticTag, retainedCreateReleaseId);",
      "                // absence proof removed",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/retained-ID create\/get\/visibility\/cleanup contract/);
  });

  it("rejects removing the stage-draft exact getRelease authority check", () => {
    const directory = workflowFixture();
    mutateRelease(
      directory,
      "            await getExactRelease(releaseId);\n",
      "            // getExactRelease removed\n",
    );

    const result = runChecker(directory);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(
      /duplicate-rejecting release-ID sequence|exact getRelease before asset mutation/,
    );
  });
});
