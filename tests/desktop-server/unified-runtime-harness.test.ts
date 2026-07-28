import { readFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  assertPositivePid,
  exactFlatRecord,
  interpretKillZeroError,
  isPrivateTempPath,
  isProcessAlive,
  preparedArtifactPath,
  request,
} from "../../scripts/test-unified-desktop-runtime.mjs";

async function withLoopbackServer(
  handler: http.RequestListener,
  exercise: (port: number) => Promise<void>,
) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback address");
  try {
    await exercise(address.port);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

describe("unified desktop runtime harness helpers", () => {
  it("uses the prepared Tauri artifact by default and permits an explicit CI override", () => {
    expect(preparedArtifactPath({})).toContain("src-tauri/resources/desktop-server/artifact");
    expect(preparedArtifactPath({ JUNBAN_UNIFIED_DESKTOP_ARTIFACT: "fixture-artifact" })).toContain(
      "fixture-artifact",
    );
  });

  it("rejects /tmp disposable roots while accepting private home-cache locations", () => {
    expect(isPrivateTempPath("/tmp/junban-runtime")).toBe(false);
    expect(isPrivateTempPath("/tmp")).toBe(false);
    expect(isPrivateTempPath("/home/test/.cache/junban-runtime")).toBe(true);
  });

  it("compares exact inventories independently of JSON object key order", () => {
    expect(exactFlatRecord({ tasks: 1, projects: 2 }, { projects: 2, tasks: 1 })).toBe(true);
    expect(exactFlatRecord({ tasks: 1 }, { tasks: 2 })).toBe(false);
    expect(exactFlatRecord({ tasks: 1 }, { tasks: 1, projects: 0 })).toBe(false);
  });

  it("connects to loopback while sending the configured Host and exposes a bounded response", async () => {
    await withLoopbackServer(
      (incoming, outgoing) => {
        expect(incoming.headers.host).toBe("hosted.runtime.test");
        expect(incoming.headers.authorization).toBe("Bearer fixture-token");
        outgoing.setHeader("X-Fixture", "present");
        outgoing.end(JSON.stringify({ observedHost: incoming.headers.host }));
      },
      async (port) => {
        const response = await request(port, "fixture-token", "/fixture", {
          host: "hosted.runtime.test",
        });
        expect(response.status).toBe(200);
        expect(response.headers.get("x-fixture")).toBe("present");
        await expect(response.text()).resolves.toBe('{"observedHost":"hosted.runtime.test"}');
        await expect(response.json()).resolves.toEqual({ observedHost: "hosted.runtime.test" });
      },
    );
  });

  it("rejects a response exceeding the configured harness bound", async () => {
    await withLoopbackServer(
      (_incoming, outgoing) => outgoing.end("oversized"),
      async (port) => {
        await expect(request(port, "", "/fixture", { maxResponseBytes: 4 })).rejects.toThrow(
          "HTTP response exceeded the acceptance-harness bound",
        );
      },
    );
  });

  it("uses native file paths for Node sql.js fixture assets", async () => {
    const source = await readFile(
      path.join(process.cwd(), "tests", "desktop-server", "unified-runtime-fixture.ts"),
      "utf8",
    );

    expect(source).toContain('import { fileURLToPath } from "node:url";');
    expect(source).toContain("fileURLToPath(new URL(");
    expect(source).not.toContain(".pathname");
    expect(fileURLToPath(new URL("file:///C:/junban/sql-wasm.wasm"), { windows: true })).toBe(
      String.raw`C:\junban\sql-wasm.wasm`,
    );
  });

  it("classifies kill(pid, 0) liveness codes without masking unexpected failures", () => {
    expect(interpretKillZeroError(Object.assign(new Error("gone"), { code: "ESRCH" }))).toBe(false);
    expect(interpretKillZeroError(Object.assign(new Error("denied"), { code: "EPERM" }))).toBe(
      true,
    );
    expect(() =>
      interpretKillZeroError(Object.assign(new Error("unexpected"), { code: "EACCES" })),
    ).toThrow(/unexpected/);
    expect(() => assertPositivePid(0)).toThrow(/positive integer process ID/);
    expect(() => assertPositivePid(-1)).toThrow(/positive integer process ID/);
    expect(() => assertPositivePid(1.5)).toThrow(/positive integer process ID/);
    expect(assertPositivePid(process.pid)).toBe(process.pid);
    expect(isProcessAlive(process.pid)).toBe(true);
    // Kernel PIDs wrap well below this range on Linux/macOS and Windows rejects it as ESRCH.
    expect(isProcessAlive(2_147_483_647)).toBe(false);
  });

  it("proves abrupt-parent guard release by joining the exact child PID before relaunch", async () => {
    const source = await readFile(
      path.join(process.cwd(), "scripts", "test-unified-desktop-runtime.mjs"),
      "utf8",
    );
    const abruptParent = source.match(
      /async function exerciseAbruptParent\([\s\S]*?\n}\n\nasync function exerciseHostedAndClients/,
    )?.[0];

    expect(abruptParent).toBeTruthy();
    expect(abruptParent).toContain("assertPositivePid(ready.pid);");
    expect(abruptParent).toContain("await assertClosed(port);");
    expect(abruptParent).toContain("await waitForPidExit(ready.pid);");
    expect(abruptParent).toContain("const relaunch = await start(");
    expect(abruptParent).toContain("await stop(relaunch, artifact.manifest.protocol);");

    const closedAt = abruptParent!.indexOf("await assertClosed(port);");
    const pidExitAt = abruptParent!.indexOf("await waitForPidExit(ready.pid);");
    const relaunchAt = abruptParent!.indexOf("const relaunch = await start(");
    const pidAssertAt = abruptParent!.indexOf("assertPositivePid(ready.pid);");
    expect(pidAssertAt).toBeGreaterThanOrEqual(0);
    expect(closedAt).toBeGreaterThan(pidAssertAt);
    expect(pidExitAt).toBeGreaterThan(closedAt);
    expect(relaunchAt).toBeGreaterThan(pidExitAt);

    expect(abruptParent).not.toContain("SQLite owner lease release");
    expect(abruptParent).not.toContain('"owner.lock"');
    expect(abruptParent).not.toContain("owner.lock");
    expect(source).toContain("export async function waitForPidExit");
    expect(source).toContain("process.kill(pid, 0)");
    expect(source).toMatch(/code === ["']ESRCH["']/);
    expect(source).toMatch(/code === ["']EPERM["']/);
  });
});
