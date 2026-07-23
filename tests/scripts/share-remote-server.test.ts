import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(ROOT, "scripts/share-remote-server.mjs");

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "junban-share-remote-server-"));
}

function runHelper(args: string[], env: Record<string, string | undefined> = {}) {
  const childEnv = { ...process.env, VITE_API_TOKEN: undefined, ...env };
  for (const [key, value] of Object.entries(childEnv)) {
    if (value === undefined) delete childEnv[key];
  }

  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    env: childEnv as NodeJS.ProcessEnv,
    encoding: "utf8",
  });
}

function readApiToken(content: string): string {
  const match = content.match(/^API_TOKEN=(.+)$/m);
  expect(match).not.toBeNull();
  return match?.[1] ?? "";
}

function removeRootEnvTokenFixtures(): void {
  for (const entry of fs.readdirSync(ROOT)) {
    if (/^\.env\.remote-server-test-.*\.local$/.test(entry)) {
      fs.rmSync(path.join(ROOT, entry), { force: true });
    }
  }
}

describe("Remote Server helper", () => {
  beforeEach(() => {
    removeRootEnvTokenFixtures();
  });

  afterEach(() => {
    removeRootEnvTokenFixtures();
  });

  it("dry-runs host config without embedding frontend tokens", () => {
    const configFile = path.join(makeTempDir(), "host.env");

    const result = runHelper([
      "host",
      "--host",
      "mac.tailnet.ts.net",
      "--url",
      "https://junban.example.com",
      "--config-file",
      configFile,
      "--no-serve-frontend",
      "--dry-run",
    ]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("API_ALLOWED_HOSTS=mac.tailnet.ts.net,junban.example.com");
    expect(result.stdout).toContain("Server URL: https://junban.example.com");
    expect(result.stdout).not.toContain("https://junban.example.com:4822");
    expect(result.stdout).not.toContain("VITE_API_TOKEN=");
    expect(fs.existsSync(configFile)).toBe(false);
  });

  it("writes host config without frontend tokens and reuses existing API_TOKEN", () => {
    const configFile = path.join(makeTempDir(), "host.env");
    const args = [
      "host",
      "--host",
      "mac.tailnet.ts.net",
      "--config-file",
      configFile,
      "--no-serve-frontend",
    ];

    const first = runHelper(args);
    expect(first.status).toBe(0);
    const firstContent = fs.readFileSync(configFile, "utf8");
    const firstToken = readApiToken(firstContent);
    expect(firstToken).toMatch(/^jbn_/);
    expect(firstContent).toContain("API_ALLOWED_HOSTS=mac.tailnet.ts.net");
    expect(firstContent).toContain("JUNBAN_SHARED_DESKTOP_AUTHORITY=true");
    expect(firstContent).toMatch(
      /^DB_PATH="?.*[\\/]com\.asf\.junban[\\/]ASF Junban[\\/]server[\\/]junban\.db"?$/m,
    );
    expect(firstContent).not.toMatch(/^VITE_API_TOKEN=/m);
    if (process.platform !== "win32") {
      expect(fs.statSync(configFile).mode & 0o777).toBe(0o600);
      fs.chmodSync(configFile, 0o644);
    }

    const second = runHelper(args);
    expect(second.status).toBe(0);
    const secondToken = readApiToken(fs.readFileSync(configFile, "utf8"));
    expect(secondToken).toBe(firstToken);
    if (process.platform !== "win32") {
      expect(fs.statSync(configFile).mode & 0o777).toBe(0o600);
    }

    const rotated = runHelper([...args, "--reset-token"]);
    expect(rotated.status).toBe(0);
    const rotatedToken = readApiToken(fs.readFileSync(configFile, "utf8"));
    expect(rotatedToken).toMatch(/^jbn_/);
    expect(rotatedToken).not.toBe(firstToken);
  });

  it.skipIf(process.platform === "win32")(
    "rejects a symlink generated config without changing its target",
    () => {
      const tempDir = makeTempDir();
      const externalFile = path.join(tempDir, "external.env");
      const configFile = path.join(tempDir, "host.env");
      fs.writeFileSync(externalFile, "API_TOKEN=external-secret\n", { mode: 0o644 });
      fs.symlinkSync(externalFile, configFile);

      const result = runHelper([
        "host",
        "--host",
        "mac.tailnet.ts.net",
        "--config-file",
        configFile,
        "--no-serve-frontend",
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/symbolic link/i);
      expect(fs.readFileSync(externalFile, "utf8")).toBe("API_TOKEN=external-secret\n");
      expect(fs.statSync(externalFile).mode & 0o777).toBe(0o644);
    },
  );

  it("refuses host frontend setup when VITE_API_TOKEN is set at build time", () => {
    const configFile = path.join(makeTempDir(), "host.env");

    const result = runHelper(
      ["host", "--host", "mac.tailnet.ts.net", "--config-file", configFile, "--dry-run"],
      { VITE_API_TOKEN: "secret" },
    );

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("VITE_API_TOKEN");
    expect(result.stderr).toContain("Remove it before building or serving");
    expect(fs.existsSync(configFile)).toBe(false);
  });

  it("refuses host frontend setup when a repo env file exports VITE_API_TOKEN", () => {
    const configFile = path.join(makeTempDir(), "host.env");
    const envFileName = `.env.remote-server-test-${process.pid}-${Date.now()}.local`;
    const envFile = path.join(ROOT, envFileName);
    fs.writeFileSync(envFile, "export VITE_API_TOKEN=leak\n", "utf8");

    try {
      const result = runHelper([
        "host",
        "--host",
        "mac.tailnet.ts.net",
        "--config-file",
        configFile,
        "--dry-run",
      ]);

      expect(result.status).toBe(1);
      expect(result.stderr).toContain(envFileName);
      expect(result.stderr).toContain("VITE_API_TOKEN");
      expect(fs.existsSync(configFile)).toBe(false);
    } finally {
      fs.rmSync(envFile, { force: true });
    }
  });

  it("refuses client config files that already contain VITE_API_TOKEN", () => {
    const configFile = path.join(makeTempDir(), "client.env");
    fs.writeFileSync(configFile, "export VITE_API_TOKEN=old-secret\n", "utf8");

    const result = runHelper([
      "client",
      "--url",
      "http://mac.tailnet.ts.net:4822",
      "--config-file",
      configFile,
    ]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("already contains VITE_API_TOKEN");
  });

  it("removes existing VITE_API_TOKEN when explicitly requested for client config", () => {
    const configFile = path.join(makeTempDir(), "client.env");
    fs.writeFileSync(configFile, "FOO=bar\nexport VITE_API_TOKEN=old-secret\n", "utf8");

    const result = runHelper([
      "client",
      "--url",
      "http://mac.tailnet.ts.net:4822",
      "--config-file",
      configFile,
      "--remove-vite-api-token",
    ]);

    expect(result.status).toBe(0);
    const content = fs.readFileSync(configFile, "utf8");
    expect(content).toContain("FOO=bar");
    expect(content).toContain("VITE_API_URL=http://mac.tailnet.ts.net:4822/api");
    expect(content).toContain("VITE_USE_BACKEND=true");
    expect(content).not.toMatch(/^VITE_API_TOKEN=/m);
    expect(content).not.toMatch(/^export\s+VITE_API_TOKEN=/m);
    expect(result.stdout).toContain("managed by VITE_API_URL and shown read-only");
    expect(result.stdout).toMatch(/return to local data.*remove VITE_API_URL.*\.env\.local/i);
  });

  it("preserves explicit HTTP port 80 instead of replacing it with the API port", () => {
    const configFile = path.join(makeTempDir(), "client.env");

    const result = runHelper([
      "client",
      "--url",
      "http://junban.example.com:80",
      "--config-file",
      configFile,
      "--dry-run",
    ]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("API URL: http://junban.example.com/api");
    expect(result.stdout).not.toContain("junban.example.com:4822");
    expect(fs.existsSync(configFile)).toBe(false);
  });

  it("refuses to start a host config that contains VITE_API_TOKEN", () => {
    const configFile = path.join(makeTempDir(), "host.env");
    fs.writeFileSync(
      configFile,
      "API_TOKEN=server-secret\nexport VITE_API_TOKEN=old-secret\n",
      "utf8",
    );

    const result = runHelper(["start-host", "--config-file", configFile, "--dry-run"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("host env file contains VITE_API_TOKEN");
  });

  it("explains missing host config and missing API_TOKEN before start", () => {
    const tempDir = makeTempDir();
    const missingFile = path.join(tempDir, "missing.env");
    const missing = runHelper(["start-host", "--config-file", missingFile, "--dry-run"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("Run pnpm share:host first");

    const configFile = path.join(tempDir, "host.env");
    fs.writeFileSync(configFile, "API_ALLOWED_HOSTS=mac.tailnet.ts.net\n", "utf8");
    const withoutToken = runHelper(["start-host", "--config-file", configFile, "--dry-run"]);
    expect(withoutToken.status).toBe(1);
    expect(withoutToken.stderr).toContain("missing API_TOKEN");
  });

  it("dry-runs a valid host start config", () => {
    const configFile = path.join(makeTempDir(), "host.env");
    fs.writeFileSync(
      configFile,
      "API_TOKEN=server-secret\nAPI_ALLOWED_HOSTS=mac.tailnet.ts.net\nAPI_SERVE_FRONTEND=false\n",
      "utf8",
    );

    const result = runHelper(["start-host", "--config-file", configFile, "--dry-run"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Would start Junban API");
    expect(result.stdout).toContain("node --import tsx src/server.ts");
  });
});
