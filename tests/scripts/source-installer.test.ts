import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  scanBoundedAppImageTree,
  verifySourceAppImage,
} from "../../scripts/verify-source-appimage.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const APP_VERSION = (
  JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")) as {
    version: string;
  }
).version;
const APP_VERSION_PATTERN = APP_VERSION.replaceAll(".", String.raw`\.`);
const INSTALLER = path.join(ROOT, "install.sh");
const UNINSTALLER = path.join(ROOT, "uninstall.sh");
const REAL_NODE = process.execPath;
const RUST_TARGET = "x86_64-unknown-linux-gnu";
const temporaryDirectories: string[] = [];

interface InstallerFixture {
  root: string;
  home: string;
  bin: string;
  target: string;
  env: NodeJS.ProcessEnv;
}

function temporaryDirectory(prefix: string): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

function writeExecutable(filePath: string, content: string): void {
  fs.writeFileSync(filePath, content, { mode: 0o755 });
}

function installerFixture(): InstallerFixture {
  const root = temporaryDirectory("junban-source-installer-");
  const home = path.join(root, "home");
  const bin = path.join(root, "stub-bin");
  const target = path.join(root, "cargo-target");
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(bin, { recursive: true });

  writeExecutable(
    path.join(bin, "node"),
    `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "-p" ]]; then
  printf '%s\n' "\${JUNBAN_TEST_NODE_MAJOR:-22}"
  exit 0
fi
if [[ "\${1:-}" == "--version" ]]; then
  printf 'v%s.0.0\n' "\${JUNBAN_TEST_NODE_MAJOR:-22}"
  exit 0
fi
if [[ "\${1:-}" == *finalize-source-appimage.mjs ]]; then
  printf '%s\\n' "$*" >> "$JUNBAN_TEST_VERIFIER_LOG"
  if [[ "\${JUNBAN_TEST_FINALIZE_FAIL:-false}" == "true" ]]; then
    exit 1
  fi
  exit 0
fi
if [[ "\${1:-}" == *verify-source-appimage.mjs ]]; then
  printf '%s\\n' "$*" >> "$JUNBAN_TEST_VERIFIER_LOG"
  if [[ "\${JUNBAN_TEST_VERIFY_FAIL:-false}" == "true" ]]; then
    exit 1
  fi
  exit 0
fi
exec "$JUNBAN_TEST_REAL_NODE" "$@"
`,
  );
  writeExecutable(
    path.join(bin, "pnpm"),
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$JUNBAN_TEST_PNPM_LOG"
if [[ "\${1:-}" == "--version" ]]; then
  echo 10.29.1
  exit 0
fi
if [[ "\${1:-}" == "build" && "\${JUNBAN_TEST_WEB_BUILD_FAIL:-false}" == "true" ]]; then
  exit 7
fi
if [[ "\${1:-}" == "exec" && "\${2:-}" == "tauri" ]]; then
  if [[ "\${JUNBAN_TEST_DESKTOP_BUILD_FAIL:-false}" == "true" ]]; then
    exit 8
  fi
  output="$CARGO_TARGET_DIR/${RUST_TARGET}/release/bundle/appimage"
  mkdir -p "$output"
  printf '%s' "\${JUNBAN_TEST_APPIMAGE_CONTENT:-verified-appimage}" > "$output/Junban_${APP_VERSION}_amd64.AppImage"
  chmod 0755 "$output/Junban_${APP_VERSION}_amd64.AppImage"
  if [[ "\${JUNBAN_TEST_DUPLICATE_APPIMAGE:-false}" == "true" ]]; then
    cp "$output/Junban_${APP_VERSION}_amd64.AppImage" "$output/Junban_${APP_VERSION}_extra.AppImage"
  fi
fi
`,
  );
  writeExecutable(path.join(bin, "cargo"), "#!/usr/bin/env bash\nexit 0\n");
  writeExecutable(
    path.join(bin, "rustc"),
    `#!/usr/bin/env bash
cat <<'EOF'
rustc 1.85.0
host: ${RUST_TARGET}
EOF
`,
  );
  writeExecutable(path.join(bin, "dpkg"), "#!/usr/bin/env bash\nexit 0\n");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    CARGO_TARGET_DIR: target,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    JUNBAN_TEST_REAL_NODE: REAL_NODE,
    JUNBAN_TEST_NODE_MAJOR: "22",
    JUNBAN_TEST_VERIFIER_LOG: path.join(root, "verifier.log"),
    JUNBAN_TEST_PNPM_LOG: path.join(root, "pnpm.log"),
    VITE_API_TOKEN: undefined,
  };
  delete env.VITE_API_TOKEN;
  return { root, home, bin, target, env };
}

function run(file: string, args: string[], env: NodeJS.ProcessEnv) {
  return spawnSync("bash", [file, ...args], {
    cwd: ROOT,
    env,
    encoding: "utf8",
  });
}

function sourceWebPaths(fixture: InstallerFixture) {
  return {
    launcher: path.join(fixture.home, ".local", "bin", "junban-web"),
    config: path.join(fixture.home, "config", "junban", "source-web.json"),
    data: path.join(fixture.home, "data", "junban", "source-web"),
  };
}

function readConfig(configPath: string) {
  return JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
}

async function writeSyntheticArtifact(root: string, target: string): Promise<void> {
  const artifact = path.join(
    root,
    "usr",
    "lib",
    "Junban",
    "resources",
    "desktop-server",
    "artifact",
  );
  const nativeBinary = Buffer.alloc(128);
  nativeBinary.write("\x7fELF", 0, "binary");
  nativeBinary[5] = 1;
  nativeBinary.writeUInt16LE(62, 18);
  const files = [
    [`bin/junban-desktop-server-${target}`, nativeBinary],
    [
      "resources/desktop-server/node_modules/better-sqlite3/build/Release/better_sqlite3.node",
      nativeBinary,
    ],
    ["resources/desktop-server/server.mjs", Buffer.from("export {};\n")],
  ] as const;

  for (const [relative, content] of files) {
    const destination = path.join(artifact, ...relative.split("/"));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content, { mode: 0o755 });
  }
  const manifest = {
    format: "junban-desktop-server-artifact",
    version: 1,
    target,
    node: { version: "22.0.0", moduleAbi: "127" },
    addon: { moduleAbi: "127" },
    appVersion: APP_VERSION,
    protocol: 1,
    compatibility: { strategy: "exact-app-version", protocol: 1 },
    files: files.map(([relative, content]) => ({
      path: relative,
      sha256: createHash("sha256").update(content).digest("hex"),
      size: content.length,
      mode: 0o755,
    })),
  };
  fs.writeFileSync(path.join(artifact, "manifest.json"), `${JSON.stringify(manifest)}\n`);
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform === "win32")("Linux source installer", () => {
  it("keeps dry-run side-effect free while describing both verified install contracts", () => {
    const fixture = installerFixture();
    const result = run(INSTALLER, ["--all", "--dry-run"], fixture.env);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("pnpm build (with no VITE_API_TOKEN source)");
    expect(result.stdout).toContain(`tauri build --target ${RUST_TARGET}`);
    expect(result.stdout).toContain("restore the prepared sidecar after linuxdeploy");
    expect(result.stdout).toContain("exact bundled desktop-server manifest");
    expect(result.stdout).toContain("random 256-bit API token");
    expect(fs.existsSync(path.join(fixture.home, ".local"))).toBe(false);
    expect(fs.existsSync(path.join(fixture.home, "config"))).toBe(false);
    expect(fs.existsSync(fixture.env.JUNBAN_TEST_VERIFIER_LOG as string)).toBe(false);
  });

  it("requires Node 22.x for desktop modes while allowing Node 24 for web-only mode", () => {
    const cases = [
      { args: ["--desktop", "--dry-run"], major: "21", status: 1 },
      { args: ["--desktop", "--dry-run"], major: "22", status: 0 },
      { args: ["--desktop", "--dry-run"], major: "24", status: 1 },
      { args: ["--all", "--dry-run"], major: "24", status: 1 },
      { args: ["--web", "--dry-run"], major: "24", status: 0 },
    ] as const;

    for (const testCase of cases) {
      const fixture = installerFixture();
      const result = run(INSTALLER, [...testCase.args], {
        ...fixture.env,
        JUNBAN_TEST_NODE_MAJOR: testCase.major,
      });

      expect(result.status, `${testCase.major}: ${result.stdout}\n${result.stderr}`).toBe(
        testCase.status,
      );
      if (testCase.status === 1) {
        expect(result.stdout).toContain(`Node.js 22.x (desktop; found v${testCase.major}.0.0)`);
        expect(result.stdout).toContain(
          "other Node major versions are incompatible with its Node ABI 127 artifact",
        );
        expect(fs.readFileSync(fixture.env.JUNBAN_TEST_PNPM_LOG as string, "utf8").trim()).toBe(
          "--version",
        );
      }
    }
  });

  it("rejects a non-native Cargo target before desktop build or replacement", () => {
    const fixture = installerFixture();
    const result = run(INSTALLER, ["--desktop"], {
      ...fixture.env,
      CARGO_BUILD_TARGET: "aarch64-unknown-linux-gnu",
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`is not the native target ${RUST_TARGET}`);
    expect(fs.readFileSync(fixture.env.JUNBAN_TEST_PNPM_LOG as string, "utf8")).not.toContain(
      "exec tauri build",
    );
    expect(fs.existsSync(path.join(fixture.home, ".local", "bin", "junban"))).toBe(false);
  });

  it("installs a private source-web config and idempotently reuses its token", () => {
    const fixture = installerFixture();
    const paths = sourceWebPaths(fixture);
    const first = run(INSTALLER, ["--web"], fixture.env);

    expect(first.status).toBe(0);
    expect(fs.statSync(paths.config).mode & 0o777).toBe(0o600);
    expect(fs.statSync(path.dirname(paths.config)).mode & 0o777).toBe(0o700);
    expect(fs.statSync(paths.data).mode & 0o777).toBe(0o700);
    expect(fs.statSync(paths.launcher).mode & 0o777).toBe(0o755);
    const firstConfig = readConfig(paths.config);
    expect(firstConfig).toMatchObject({
      format: "junban-source-web-config",
      version: 1,
      apiHost: "127.0.0.1",
      apiPort: 4822,
      allowedHosts: "localhost,127.0.0.1,::1",
      allowedOrigins: "http://localhost:4822,http://127.0.0.1:4822",
      serveFrontend: true,
      storageMode: "sqlite",
      databasePath: path.join(paths.data, "junban.db"),
    });
    expect(firstConfig.apiToken).toMatch(/^jbn_[A-Za-z0-9_-]{43}$/);
    expect(fs.readFileSync(paths.launcher, "utf8")).toContain("/usr/bin/env node --import tsx");
    expect(fs.readFileSync(paths.launcher, "utf8")).not.toContain("VITE_API_TOKEN");
    expect(fs.readFileSync(paths.launcher, "utf8")).not.toContain(String(firstConfig.apiToken));

    const tokenResult = spawnSync(paths.launcher, ["token"], {
      env: fixture.env,
      encoding: "utf8",
      cwd: fixture.root,
    });
    expect(tokenResult.status, tokenResult.stderr).toBe(0);
    expect(tokenResult.stdout.trim()).toBe(firstConfig.apiToken);

    const second = run(INSTALLER, ["--web"], fixture.env);
    expect(second.status, `${second.stdout}\n${second.stderr}`).toBe(0);
    expect(readConfig(paths.config).apiToken).toBe(firstConfig.apiToken);
    expect(second.stdout).toContain("Reusing private source-web config");
  });

  it("refuses a build-time VITE_API_TOKEN before writing source-web config or assets", () => {
    const fixture = installerFixture();
    const paths = sourceWebPaths(fixture);
    const result = run(INSTALLER, ["--web"], {
      ...fixture.env,
      VITE_API_TOKEN: "must-not-be-embedded",
    });

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("VITE_API_TOKEN is set in the shell");
    expect(fs.existsSync(paths.config)).toBe(false);
    expect(fs.existsSync(paths.launcher)).toBe(false);
    expect(fs.readFileSync(fixture.env.JUNBAN_TEST_PNPM_LOG as string, "utf8")).not.toMatch(
      /^build$/m,
    );
  });

  it("rejects wrong-mode and symlinked source-web configs without replacing their targets", () => {
    const fixture = installerFixture();
    const paths = sourceWebPaths(fixture);
    expect(run(INSTALLER, ["--web"], fixture.env).status).toBe(0);
    const launcherBefore = fs.readFileSync(paths.launcher);

    fs.chmodSync(paths.config, 0o644);
    const wrongMode = run(INSTALLER, ["--web"], fixture.env);
    expect(wrongMode.status).toBe(1);
    expect(`${wrongMode.stdout}${wrongMode.stderr}`).toMatch(/mode 0600/);
    expect(fs.readFileSync(paths.launcher)).toEqual(launcherBefore);

    const external = path.join(fixture.root, "external-config.json");
    fs.writeFileSync(external, "external\n", { mode: 0o600 });
    fs.rmSync(paths.config);
    fs.symlinkSync(external, paths.config);
    const symlinked = run(INSTALLER, ["--web"], fixture.env);
    expect(symlinked.status).toBe(1);
    expect(`${symlinked.stdout}${symlinked.stderr}`).toMatch(/symbolic link/);
    expect(fs.readFileSync(external, "utf8")).toBe("external\n");
  });

  it("loads only validated source-web authority into the server environment", () => {
    const fixture = installerFixture();
    const fakeRoot = path.join(fixture.root, "retained-source");
    const capture = path.join(fixture.root, "environment.json");
    const config = path.join(fixture.home, "config", "junban", "source-web.json");
    const data = path.join(fixture.home, "data", "junban", "source-web");
    fs.mkdirSync(path.join(fakeRoot, "dist"), { recursive: true });
    fs.mkdirSync(path.join(fakeRoot, "src"), { recursive: true });
    fs.writeFileSync(path.join(fakeRoot, "dist", "index.html"), "<!doctype html>\n");
    fs.writeFileSync(
      path.join(fakeRoot, "src", "server.ts"),
      `import fs from "node:fs";
fs.writeFileSync(process.env.JUNBAN_TEST_ENV_CAPTURE!, JSON.stringify({
  API_HOST: process.env.API_HOST,
  API_PORT: process.env.API_PORT,
  API_TOKEN: process.env.API_TOKEN,
  API_ALLOWED_HOSTS: process.env.API_ALLOWED_HOSTS,
  API_ALLOWED_ORIGINS: process.env.API_ALLOWED_ORIGINS,
  API_SERVE_FRONTEND: process.env.API_SERVE_FRONTEND,
  FRONTEND_DIST_PATH: process.env.FRONTEND_DIST_PATH,
  DB_PATH: process.env.DB_PATH,
  STORAGE_MODE: process.env.STORAGE_MODE,
  LOG_LEVEL: process.env.LOG_LEVEL,
  VITE_API_TOKEN: process.env.VITE_API_TOKEN,
}));
`,
    );
    const runtime = path.join(ROOT, "scripts", "source-web-runtime.mjs");
    const init = spawnSync(
      REAL_NODE,
      [runtime, "init", "--config", config, "--root", fakeRoot, "--data", data],
      {
        cwd: ROOT,
        encoding: "utf8",
      },
    );
    expect(init.status).toBe(0);

    const serve = spawnSync(
      REAL_NODE,
      ["--import", "tsx", runtime, "serve", "--config", config, "--root", fakeRoot, "--data", data],
      {
        cwd: ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          JUNBAN_TEST_ENV_CAPTURE: capture,
          API_HOST: "0.0.0.0",
          API_TOKEN: "unsafe-override",
          API_SERVE_FRONTEND: "false",
          LOG_LEVEL: "error",
          VITE_API_TOKEN: "must-be-removed",
        },
      },
    );
    expect(serve.status).toBe(0);
    const captured = JSON.parse(fs.readFileSync(capture, "utf8")) as Record<string, string>;
    const generated = readConfig(config);
    expect(captured).toMatchObject({
      API_HOST: "127.0.0.1",
      API_PORT: "4822",
      API_TOKEN: generated.apiToken,
      API_ALLOWED_HOSTS: "localhost,127.0.0.1,::1",
      API_ALLOWED_ORIGINS: "http://localhost:4822,http://127.0.0.1:4822",
      API_SERVE_FRONTEND: "true",
      FRONTEND_DIST_PATH: path.join(fakeRoot, "dist"),
      DB_PATH: path.join(data, "junban.db"),
      STORAGE_MODE: "sqlite",
      LOG_LEVEL: "error",
    });
    expect(captured).not.toHaveProperty("VITE_API_TOKEN");
  });

  it("selects and verifies exactly one native AppImage before atomic replacement", () => {
    const fixture = installerFixture();
    const installed = path.join(fixture.home, ".local", "bin", "junban");
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.writeFileSync(installed, "previous-install", { mode: 0o755 });

    const result = run(INSTALLER, ["--desktop"], fixture.env);
    expect(result.status).toBe(0);
    expect(fs.readFileSync(installed, "utf8")).toBe("verified-appimage");
    expect(fs.statSync(installed).mode & 0o777).toBe(0o755);
    expect(
      fs.readdirSync(path.dirname(installed)).filter((name) => name.startsWith(".Junban_")),
    ).toEqual([]);
    const verifierLog = fs.readFileSync(fixture.env.JUNBAN_TEST_VERIFIER_LOG as string, "utf8");
    expect(verifierLog).toContain("finalize-source-appimage.mjs");
    expect(verifierLog).toContain("verify-source-appimage.mjs");
    expect(verifierLog).toContain(`--target ${RUST_TARGET}`);
    expect(verifierLog).toMatch(
      new RegExp(String.raw`--bundle .*\.Junban_${APP_VERSION_PATTERN}\.[A-Za-z0-9]+\.AppImage`),
    );
    expect(
      fs.readFileSync(
        path.join(fixture.home, ".local", "share", "applications", "junban.desktop"),
        "utf8",
      ),
    ).toContain(`Exec=${installed}`);
  });

  it("preserves the prior desktop install when post-linuxdeploy finalization fails", () => {
    const fixture = installerFixture();
    const installed = path.join(fixture.home, ".local", "bin", "junban");
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.writeFileSync(installed, "previous-install", { mode: 0o755 });
    const env = { ...fixture.env, JUNBAN_TEST_FINALIZE_FAIL: "true" };

    const result = run(INSTALLER, ["--desktop"], env);
    expect(result.status).toBe(1);
    expect(fs.readFileSync(installed, "utf8")).toBe("previous-install");
    expect(result.stdout).toContain("AppImage finalization failed");
    const verifierLog = fs.readFileSync(fixture.env.JUNBAN_TEST_VERIFIER_LOG as string, "utf8");
    expect(verifierLog).toContain("finalize-source-appimage.mjs");
    expect(verifierLog).not.toContain("verify-source-appimage.mjs");
  });

  it("preserves the prior desktop install on verification failure and reports web partial success", () => {
    const fixture = installerFixture();
    const installed = path.join(fixture.home, ".local", "bin", "junban");
    fs.mkdirSync(path.dirname(installed), { recursive: true });
    fs.writeFileSync(installed, "previous-install", { mode: 0o755 });
    const env = { ...fixture.env, JUNBAN_TEST_VERIFY_FAIL: "true" };

    const result = run(INSTALLER, ["--all"], env);
    expect(result.status).toBe(1);
    expect(fs.readFileSync(installed, "utf8")).toBe("previous-install");
    expect(
      fs.readdirSync(path.dirname(installed)).filter((name) => name.startsWith(".Junban_")),
    ).toEqual([]);
    expect(fs.existsSync(sourceWebPaths(fixture).launcher)).toBe(true);
    expect(result.stdout).toContain("Junban Source Web Server");
    expect(result.stdout).toContain("Desktop AppImage was not installed");
  });

  it("rejects ambiguous AppImage output before invoking the verifier", () => {
    const fixture = installerFixture();
    const env = { ...fixture.env, JUNBAN_TEST_DUPLICATE_APPIMAGE: "true" };
    const result = run(INSTALLER, ["--desktop"], env);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain("found 2");
    expect(fs.existsSync(fixture.env.JUNBAN_TEST_VERIFIER_LOG as string)).toBe(false);
    expect(fs.existsSync(path.join(fixture.home, ".local", "bin", "junban"))).toBe(false);
  });

  it("uninstalls launchers while preserving private source-web config and data", () => {
    const fixture = installerFixture();
    const paths = sourceWebPaths(fixture);
    expect(run(INSTALLER, ["--web"], fixture.env).status).toBe(0);
    fs.writeFileSync(path.join(paths.data, "junban.db"), "user-data", { mode: 0o600 });

    const result = run(UNINSTALLER, [], fixture.env);
    expect(result.status).toBe(0);
    expect(fs.existsSync(paths.launcher)).toBe(false);
    expect(fs.existsSync(paths.config)).toBe(true);
    expect(fs.readFileSync(path.join(paths.data, "junban.db"), "utf8")).toBe("user-data");
    expect(result.stdout).toContain(`Preserved source-web config: ${paths.config}`);
    expect(result.stdout).toContain(`Preserved source-web data:   ${paths.data}`);
  });
});

describe.skipIf(process.platform === "win32")("source AppImage verifier", () => {
  function appImageTree(): string {
    return temporaryDirectory("junban-appimage-tree-");
  }

  it("accepts bounded internal file, directory, and chained symbolic links", async () => {
    const root = appImageTree();
    fs.mkdirSync(path.join(root, "real", "assets"), { recursive: true });
    fs.writeFileSync(path.join(root, "real", "assets", "icon.png"), "icon");
    fs.symlinkSync("real", path.join(root, "directory-link"));
    fs.symlinkSync("directory-link/assets/icon.png", path.join(root, "icon-link"));
    fs.symlinkSync("icon-link", path.join(root, "chained-link"));

    await expect(scanBoundedAppImageTree(root)).resolves.toMatchObject({ files: 6 });
  });

  it("rejects relative symbolic links that escape the extracted root", async () => {
    const root = appImageTree();
    fs.symlinkSync("../outside", path.join(root, "escape"));

    await expect(scanBoundedAppImageTree(root)).rejects.toThrow(/escapes the extracted root/);
  });

  it("rejects arbitrary absolute symbolic links", async () => {
    const root = appImageTree();
    fs.symlinkSync("/etc/passwd", path.join(root, "absolute"));

    await expect(scanBoundedAppImageTree(root)).rejects.toThrow(/absolute symbolic link/);
  });

  it("allows only the conventional root .DirIcon absolute build-time link", async () => {
    const valid = appImageTree();
    fs.symlinkSync(
      "/build/tauri/target/release/bundle/appimage/Junban.AppDir/Junban.png",
      path.join(valid, ".DirIcon"),
    );
    await expect(scanBoundedAppImageTree(valid)).resolves.toMatchObject({ files: 1 });

    for (const [entry, target] of [
      [".DirIcon", "/build/Junban.AppDir/Other.png"],
      ["other", "/build/Junban.AppDir/Junban.png"],
    ]) {
      const invalid = appImageTree();
      fs.symlinkSync(target, path.join(invalid, entry));
      await expect(scanBoundedAppImageTree(invalid)).rejects.toThrow(/absolute symbolic link/);
    }

    const nested = appImageTree();
    fs.mkdirSync(path.join(nested, "icons"));
    fs.symlinkSync("/build/Junban.AppDir/Junban.png", path.join(nested, "icons", ".DirIcon"));
    await expect(scanBoundedAppImageTree(nested)).rejects.toThrow(/absolute symbolic link/);
  });

  it("rejects broken, cyclic, and escaping internal symbolic-link chains", async () => {
    const broken = appImageTree();
    fs.symlinkSync("missing", path.join(broken, "broken"));
    await expect(scanBoundedAppImageTree(broken)).rejects.toThrow(/is broken/);

    const cyclic = appImageTree();
    fs.symlinkSync("second", path.join(cyclic, "first"));
    fs.symlinkSync("first", path.join(cyclic, "second"));
    await expect(scanBoundedAppImageTree(cyclic)).rejects.toThrow(/cycle detected/);

    const escapingChain = appImageTree();
    fs.symlinkSync("../outside", path.join(escapingChain, "second"));
    fs.symlinkSync("second", path.join(escapingChain, "first"));
    await expect(scanBoundedAppImageTree(escapingChain)).rejects.toThrow(
      /escapes the extracted root/,
    );
  });

  it("rejects special nodes and counts symbolic-link bytes and nodes against bounds", async () => {
    const special = appImageTree();
    const fifo = path.join(special, "named-pipe");
    const mkfifo = spawnSync("mkfifo", [fifo], { encoding: "utf8" });
    expect(mkfifo.status, mkfifo.stderr).toBe(0);
    await expect(scanBoundedAppImageTree(special)).rejects.toThrow(/unsupported special entry/);

    const bounded = appImageTree();
    fs.writeFileSync(path.join(bounded, "target"), "x");
    fs.symlinkSync("target", path.join(bounded, "link"));
    await expect(
      scanBoundedAppImageTree(bounded, { maxFiles: 1, maxExtractedBytes: 100 }),
    ).rejects.toThrow(/file or byte limit/);
    await expect(
      scanBoundedAppImageTree(bounded, { maxFiles: 10, maxExtractedBytes: 6 }),
    ).rejects.toThrow(/file or byte limit/);
  });

  it("extracts the exact candidate and applies the existing manifest verifier", async () => {
    const root = temporaryDirectory("junban-source-appimage-verifier-");
    const payload = path.join(root, "payload");
    const temporaryParent = path.join(root, "temporary");
    const appImage = path.join(root, `Junban_${APP_VERSION}_amd64.AppImage`);
    fs.mkdirSync(payload);
    fs.mkdirSync(temporaryParent, { mode: 0o700 });
    await writeSyntheticArtifact(payload, RUST_TARGET);
    writeExecutable(
      appImage,
      `#!/usr/bin/env bash
set -euo pipefail
[[ "\${1:-}" == "--appimage-extract" ]]
cp -R -- ${JSON.stringify(payload)} squashfs-root
`,
    );

    await expect(
      verifySourceAppImage({ target: RUST_TARGET, bundle: appImage, temporaryParent }),
    ).resolves.toMatchObject({ manifest: { target: RUST_TARGET } });
    expect(fs.readdirSync(temporaryParent)).toEqual([]);
  });
});
