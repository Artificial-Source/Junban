import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const children = new Set<ChildProcess>();
const fixtures = new Set<string>();

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("No test port"));
        return;
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function waitForHealth(port: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) return;
    } catch {
      // The listener is not ready yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Shared authority server did not become healthy");
}

async function waitForExit(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve) => child.once("exit", (code) => resolve(code)));
}

afterEach(async () => {
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  children.clear();
  for (const fixture of fixtures) await rm(fixture, { recursive: true, force: true });
  fixtures.clear();
});

describe("served web desktop storage authority", () => {
  it("owns the packaged AppData database exclusively and releases the owner lock", async () => {
    const fixture = await mkdtemp(path.join(os.homedir(), ".junban-shared-authority-test-"));
    fixtures.add(fixture);
    const legacyDirectory = path.join(fixture, "com.asf.junban", "ASF Junban");
    const serverDirectory = path.join(legacyDirectory, "server");
    await mkdir(legacyDirectory, { recursive: true });
    const port = await freePort();
    const env = {
      ...process.env,
      JUNBAN_SHARED_DESKTOP_AUTHORITY: "true",
      DB_PATH: path.join(serverDirectory, "junban.db"),
      STORAGE_MODE: "sqlite",
      MARKDOWN_PATH: path.join(fixture, "markdown"),
      PLUGIN_DIR: path.join(fixture, "plugins"),
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      API_TOKEN: "shared-authority-test-token",
      API_SERVE_FRONTEND: "false",
      LOG_LEVEL: "error",
    };
    const start = () => {
      const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
        cwd: process.cwd(),
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.add(child);
      return child;
    };

    const owner = start();
    await waitForHealth(port);
    expect(
      JSON.parse(await readFile(path.join(serverDirectory, "storage-authority.json"), "utf8")),
    ).toMatchObject({ format: "junban-desktop-storage-authority", version: 1, source: "fresh" });
    expect(await readFile(path.join(serverDirectory, "owner.lock"), "utf8")).toContain(
      '"format":"junban-desktop-owner"',
    );

    const contender = start();
    let contenderError = "";
    contender.stderr?.on("data", (chunk) => {
      contenderError += String(chunk);
    });
    expect(await waitForExit(contender)).toBe(1);
    children.delete(contender);
    expect(contenderError).toContain("DESKTOP_OWNER_ACTIVE");

    owner.kill("SIGTERM");
    expect(await waitForExit(owner)).toBe(0);
    children.delete(owner);
    await expect(readFile(path.join(serverDirectory, "owner.lock"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(fetch(`http://127.0.0.1:${port}/api/health`)).rejects.toThrow();
  }, 20_000);
});
