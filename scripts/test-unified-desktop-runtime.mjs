#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const READY_TIMEOUT_MS = 15_000;
const EXIT_TIMEOUT_MS = 20_000;
const POLL_TIMEOUT_MS = 12_000;
const MAX_PROTOCOL_BYTES = 1_024;
const DESKTOP_SERVER_ADMIT_FRAME = '{"kind":"admit","protocol":2}\n';
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 12_000;

export function preparedArtifactPath(source = process.env) {
  return path.resolve(
    source.JUNBAN_UNIFIED_DESKTOP_ARTIFACT ??
      path.join(root, "src-tauri", "resources", "desktop-server", "artifact"),
  );
}

export function isPrivateTempPath(directory) {
  const resolved = path.resolve(directory);
  return (
    resolved !== path.parse(resolved).root &&
    resolved !== `${path.sep}tmp` &&
    !resolved.startsWith(`${path.sep}tmp${path.sep}`)
  );
}

async function privateDisposableDirectory() {
  const cacheRoot = process.env.XDG_CACHE_HOME
    ? path.resolve(process.env.XDG_CACHE_HOME)
    : path.join(os.homedir(), ".cache");
  if (!isPrivateTempPath(cacheRoot))
    throw new Error("Unified runtime requires a private non-/tmp cache");
  await mkdir(cacheRoot, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(path.join(cacheRoot, "junban-unified-runtime-"));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  return directory;
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function unusedPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string")
        return reject(new Error("Could not reserve loopback port"));
      server.close((error) => (error ? reject(error) : resolve(address.port)));
    });
  });
}

async function poll(description, predicate, timeout = POLL_TIMEOUT_MS) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${description}`);
}

export function assertPositivePid(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error("Expected a positive integer process ID");
  }
  return pid;
}

/**
 * Interprets process.kill(pid, 0) failure codes for liveness probes.
 * ESRCH means the process has exited; EPERM means it still exists but signal delivery is denied.
 */
export function interpretKillZeroError(error) {
  const code = error && typeof error === "object" ? error.code : undefined;
  if (code === "ESRCH") return false;
  if (code === "EPERM") return true;
  throw error;
}

export function isProcessAlive(pid) {
  assertPositivePid(pid);
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return interpretKillZeroError(error);
  }
}

export async function waitForPidExit(pid, timeout = EXIT_TIMEOUT_MS) {
  assertPositivePid(pid);
  await poll(`process ${pid} exit`, () => !isProcessAlive(pid), timeout);
}

function waitForExit(child, label) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${label} did not exit in time`));
    }, EXIT_TIMEOUT_MS);
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal });
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitForProtocol(child, expected) {
  return new Promise((resolve, reject) => {
    let stdout = Buffer.alloc(0);
    const timer = setTimeout(
      () => done(new Error("Timed out waiting for staged sidecar readiness")),
      READY_TIMEOUT_MS,
    );
    const onData = (chunk) => {
      stdout = Buffer.concat([stdout, chunk]);
      if (stdout.byteLength > MAX_PROTOCOL_BYTES)
        return done(new Error("Sidecar protocol exceeded its bound"));
      const newline = stdout.indexOf(0x0a);
      if (newline < 0) return;
      try {
        const message = JSON.parse(stdout.subarray(0, newline).toString("utf8"));
        if (
          !message ||
          message.protocol !== expected.protocol ||
          message.buildVersion !== expected.buildVersion
        ) {
          throw new Error("Unexpected staged sidecar protocol response");
        }
        if (message.kind === "error" && typeof message.code === "string") {
          throw new Error(`Staged sidecar rejected startup: ${message.code}`);
        }
        if (message.kind !== "ready" && message.kind !== "recovery-complete") {
          throw new Error("Unexpected staged sidecar protocol response");
        }
        done(null, message);
      } catch (error) {
        done(
          error instanceof Error ? error : new Error("Invalid staged sidecar protocol response"),
        );
      }
    };
    const onExit = () => done(new Error("Staged sidecar exited before readiness"));
    const done = (error, value) => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
      error ? reject(error) : resolve(value);
    };
    child.stdout.on("data", onData);
    child.once("exit", onExit);
  });
}

async function verifyArtifact(artifact) {
  const manifestPath = path.join(artifact, "manifest.json");
  if (!(await fileExists(manifestPath))) {
    throw new Error(
      "Prepared Tauri desktop-server artifact is missing; run pnpm prepare:tauri-desktop-server first",
    );
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  if (
    manifest.format !== "junban-desktop-server-artifact" ||
    manifest.protocol !== 2 ||
    manifest.compatibility?.protocol !== 2 ||
    !Array.isArray(manifest.files)
  ) {
    throw new Error("Prepared Tauri desktop-server artifact manifest is invalid");
  }
  for (const entry of manifest.files) {
    const absolute = path.join(artifact, ...entry.path.split("/"));
    const details = await stat(absolute);
    const digest = createHash("sha256")
      .update(await readFile(absolute))
      .digest("hex");
    if (!details.isFile() || details.size !== entry.size || digest !== entry.sha256) {
      throw new Error("Prepared Tauri desktop-server artifact verification failed");
    }
  }
  const executableEntry = manifest.files.find((entry) =>
    entry.path.startsWith("bin/junban-desktop-server-"),
  );
  if (!executableEntry) throw new Error("Prepared Tauri desktop-server runtime is incomplete");
  return {
    manifest,
    executable: path.join(artifact, ...executableEntry.path.split("/")),
    resources: path.join(artifact, "resources", "desktop-server"),
  };
}

function token() {
  return randomBytes(32).toString("hex");
}

function sidecarEnvironment({
  manifest,
  data,
  port,
  apiToken,
  hosted = false,
  hosts = "",
  origins = "",
  authority,
  frontend,
  registry,
}) {
  const serverDirectory = authority?.serverDirectory ?? path.join(data, "server");
  return {
    ...process.env,
    NODE_ENV: "production",
    JUNBAN_DESKTOP_SIDECAR: "1",
    JUNBAN_DESKTOP_SIDECAR_PROTOCOL: String(manifest.protocol),
    JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION: manifest.appVersion,
    JUNBAN_DESKTOP_OWNER_LOCK: path.join(serverDirectory, "owner.lock"),
    ...(authority
      ? {
          JUNBAN_DESKTOP_LEGACY_DB_DIR: authority.legacyDirectory,
          JUNBAN_DESKTOP_SERVER_DB_DIR: authority.serverDirectory,
        }
      : {}),
    STORAGE_MODE: "sqlite",
    DB_PATH: path.join(serverDirectory, "junban.db"),
    API_HOST: "127.0.0.1",
    API_PORT: String(port),
    API_TOKEN: apiToken,
    API_SERVE_FRONTEND: String(hosted),
    API_ALLOWED_HOSTS: hosts,
    API_ALLOWED_ORIGINS: origins,
    FRONTEND_DIST_PATH: authority?.resources ?? frontend,
    PLUGIN_DIR: path.join(data, "plugins"),
    PLUGIN_REGISTRY_URL: authority?.registry ?? registry,
    LOG_LEVEL: "error",
  };
}

function launch(artifact, options) {
  const env = sidecarEnvironment({
    ...options,
    manifest: artifact.manifest,
    frontend: path.join(artifact.resources, "frontend"),
    registry: path.join(artifact.resources, "sources.json"),
  });
  const child = spawn(artifact.executable, [path.join(artifact.resources, "server.mjs")], {
    cwd: artifact.resources,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  return { child, env, database: env.DB_PATH, lock: env.JUNBAN_DESKTOP_OWNER_LOCK };
}

async function start(artifact, options) {
  await mkdir(options.authority?.serverDirectory ?? path.join(options.data, "server"), {
    recursive: true,
    mode: 0o700,
  });
  const run = launch(artifact, options);
  const readyPromise = waitForProtocol(run.child, {
    protocol: artifact.manifest.protocol,
    buildVersion: artifact.manifest.appVersion,
  });
  run.child.stdin.write(DESKTOP_SERVER_ADMIT_FRAME);
  const ready = await readyPromise;
  if (ready.kind !== "ready" || ready.port !== options.port) {
    run.child.kill("SIGKILL");
    throw new Error("Staged sidecar did not report exact readiness");
  }
  return run;
}

async function stop(run, protocol) {
  if (run.child.exitCode !== null || run.child.signalCode !== null) return;
  run.child.stdin.end(`${JSON.stringify({ kind: "shutdown", protocol })}\n`);
  const exit = await waitForExit(run.child, "staged sidecar shutdown");
  if (exit.code !== 0 || exit.signal !== null)
    throw new Error("Staged sidecar did not shut down cleanly");
}

export async function request(port, apiToken, pathname, options = {}) {
  const headers = new Headers(options.headers);
  headers.set("Host", options.host ?? "localhost");
  if (apiToken && !headers.has("authorization")) {
    headers.set("Authorization", `Bearer ${apiToken}`);
  }

  const body = options.body;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  const timeout = options.timeout ?? REQUEST_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (error, response) => {
      if (settled) return;
      settled = true;
      error ? reject(error) : resolve(response);
    };
    const client = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathname,
        method: options.method ?? "GET",
        headers: Object.fromEntries(headers),
      },
      (response) => {
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          const bytes = Buffer.from(chunk);
          size += bytes.byteLength;
          if (size > maxResponseBytes) {
            const error = new Error("HTTP response exceeded the acceptance-harness bound");
            response.destroy(error);
            done(error);
            return;
          }
          chunks.push(bytes);
        });
        response.once("error", (error) => done(error));
        response.once("end", () => {
          const payload = Buffer.concat(chunks);
          done(null, {
            status: response.statusCode ?? 0,
            headers: new Headers(response.headers),
            text: async () => payload.toString("utf8"),
            json: async () => JSON.parse(payload.toString("utf8")),
          });
        });
      },
    );
    client.once("error", (error) => done(error));
    client.setTimeout(timeout, () => {
      client.destroy(new Error("HTTP request timed out"));
    });
    client.end(body);
  });
}

async function json(response, expectedStatus) {
  if (response.status !== expectedStatus)
    throw new Error(`Unexpected HTTP status ${response.status}`);
  return response.json();
}

export function exactFlatRecord(left, right) {
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  const leftEntries = Object.entries(left).sort(([a], [b]) => a.localeCompare(b));
  const rightEntries = Object.entries(right).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(leftEntries) === JSON.stringify(rightEntries);
}

async function assertClosed(port) {
  await poll("sidecar listener closure", async () => {
    try {
      await request(port, "", "/api/health", { timeout: 250 });
      return false;
    } catch {
      return true;
    }
  });
}

function waitForController(child) {
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(
      () => done(new Error("Timed out waiting for abrupt-parent controller")),
      READY_TIMEOUT_MS,
    );
    const onData = (chunk) => {
      output += String(chunk);
      const newline = output.indexOf("\n");
      if (newline < 0) return;
      try {
        const message = JSON.parse(output.slice(0, newline));
        if (message.kind !== "ready" || !Number.isInteger(message.pid)) throw new Error();
        done(null, message);
      } catch {
        done(new Error("Invalid abrupt-parent controller response"));
      }
    };
    const onExit = () => done(new Error("Abrupt-parent controller exited before readiness"));
    const done = (error, value) => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
      error ? reject(error) : resolve(value);
    };
    child.stdout.on("data", onData);
    child.once("error", (error) => done(error));
    child.once("exit", onExit);
  });
}

async function exerciseAbruptParent(artifact, rootDirectory) {
  const data = path.join(rootDirectory, "abrupt");
  await mkdir(data, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const apiToken = token();
  const env = sidecarEnvironment({
    manifest: artifact.manifest,
    data,
    port,
    apiToken,
    frontend: path.join(artifact.resources, "frontend"),
    registry: path.join(artifact.resources, "sources.json"),
  });
  await mkdir(path.join(data, "server"), { recursive: true, mode: 0o700 });
  const requestFile = path.join(data, "controller-request.json");
  await writeFile(
    requestFile,
    JSON.stringify({
      executable: artifact.executable,
      server: path.join(artifact.resources, "server.mjs"),
      cwd: artifact.resources,
      env,
      port,
      protocol: artifact.manifest.protocol,
    }),
    { mode: 0o600 },
  );
  const controller = spawn(
    process.execPath,
    [path.join(root, "scripts", "unified-desktop-runtime-controller.mjs"), requestFile],
    { cwd: root, stdio: ["ignore", "pipe", "pipe"] },
  );
  controller.stderr.resume();
  const ready = await waitForController(controller);
  // ready.pid is the controller's exact child/sidecar authority and must be validated
  // before any signal or process-exit proof uses it.
  assertPositivePid(ready.pid);
  controller.kill(process.platform === "win32" ? undefined : "SIGKILL");
  await waitForExit(controller, "abrupt-parent controller");
  await assertClosed(port);
  await waitForPidExit(ready.pid);
  const relaunch = await start(artifact, { data, port: await unusedPort(), apiToken: token() });
  await stop(relaunch, artifact.manifest.protocol);
}

async function exerciseHostedAndClients(artifact, rootDirectory) {
  const data = path.join(rootDirectory, "hosted");
  await mkdir(data, { recursive: true, mode: 0o700 });
  const offPort = await unusedPort();
  const oldToken = token();
  const off = await start(artifact, { data, port: offPort, apiToken: oldToken, hosted: false });
  try {
    if ((await request(offPort, "", "/", { host: "localhost" })).status !== 404)
      throw new Error("Hosted-off sidecar served frontend");
    if ((await request(offPort, "", "/", { host: "hosted.runtime.test" })).status !== 403)
      throw new Error("Hosted-off sidecar admitted configured remote Host");
  } finally {
    await stop(off, artifact.manifest.protocol);
  }
  const port = await unusedPort();
  const host = "hosted.runtime.test";
  const on = await start(artifact, {
    data,
    port,
    apiToken: oldToken,
    hosted: true,
    hosts: host,
    origins: `https://${host}`,
  });
  try {
    if ((await request(port, "", "/", { host })).status !== 200)
      throw new Error("Hosted sidecar did not serve exact Host");
    if ((await request(port, "", "/", { host: `near-${host}` })).status !== 403)
      throw new Error("Hosted sidecar admitted near-match Host");
    if ((await request(port, "", "/api/tasks", { host })).status !== 401)
      throw new Error("Hosted protected API accepted no token");
    const cors = await request(port, oldToken, "/api/tasks", {
      host,
      headers: { Origin: `https://${host}` },
    });
    if (
      cors.status !== 200 ||
      cors.headers.get("access-control-allow-origin") !== `https://${host}`
    )
      throw new Error("Hosted exact Origin was not admitted");
    const create = await request(port, oldToken, "/api/tasks", {
      method: "POST",
      host,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "junban-1.1.123456789012345678901",
      },
      body: JSON.stringify({ title: "Two client runtime task" }),
    });
    const created = await json(create, 201);
    if (!created || typeof created.id !== "string")
      throw new Error("Task create did not return a canonical task ID");
    const seen = await json(
      await request(port, oldToken, `/api/tasks/${encodeURIComponent(created.id)}`, { host }),
      200,
    );
    if (seen.id !== created.id || seen.status !== "pending")
      throw new Error("Second client did not observe created task state");
    const mutation = await request(port, oldToken, `/api/tasks/${encodeURIComponent(created.id)}`, {
      method: "PATCH",
      host,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "junban-1.2.123456789012345678902",
      },
      body: JSON.stringify({ status: "completed" }),
    });
    await json(mutation, 200);
    const reconciled = await json(
      await request(port, oldToken, `/api/tasks/${encodeURIComponent(created.id)}`, { host }),
      200,
    );
    if (reconciled.id !== created.id || reconciled.status !== "completed")
      throw new Error("First client did not reconcile second-client mutation");
  } finally {
    await stop(on, artifact.manifest.protocol);
  }
  const newToken = token();
  const rotated = await start(artifact, {
    data,
    port: await unusedPort(),
    apiToken: newToken,
    hosted: true,
    hosts: host,
    origins: `https://${host}`,
  });
  try {
    if (
      (await request(Number(rotated.env.API_PORT), oldToken, "/api/tasks", { host })).status !== 401
    )
      throw new Error("Rotated sidecar accepted prior token");
    if (
      (await request(Number(rotated.env.API_PORT), newToken, "/api/tasks", { host })).status !== 200
    )
      throw new Error("Rotated sidecar rejected replacement token");
    if (
      (
        await request(Number(rotated.env.API_PORT), newToken, "/api/tasks", {
          host,
          headers: { Origin: `https://near-${host}` },
        })
      ).headers.get("access-control-allow-origin")
    )
      throw new Error("Hosted sidecar admitted near-match Origin");
  } finally {
    await stop(rotated, artifact.manifest.protocol);
  }
}

async function runFixture(method, filePath) {
  const modulePath = path.join(root, "tests", "desktop-server", "unified-runtime-fixture.ts");
  // The fixture deliberately creates a historical sql.js image through the
  // browser migration module, whose SQL imports use Vite's ?raw transform.
  const program = `import { createServer } from "vite"; const vite = await createServer({ logLevel: "silent", server: { middlewareMode: true }, appType: "custom" }); try { const fixture = await vite.ssrLoadModule(${JSON.stringify(modulePath)}); const value = await fixture.${method}(process.argv[1]); process.stdout.write(JSON.stringify(value)); } finally { await vite.close(); }`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", program, filePath], {
    cwd: root,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.resume();
  const exit = await waitForExit(child, "sql.js legacy fixture");
  if (exit.code !== 0) throw new Error("sql.js legacy fixture creation failed");
  return JSON.parse(stdout);
}

async function exerciseCutoverAndRollback(artifact, rootDirectory) {
  const data = path.join(rootDirectory, "cutover");
  const legacyDirectory = path.join(data, "ASF Junban");
  const serverDirectory = path.join(legacyDirectory, "server");
  await mkdir(legacyDirectory, { recursive: true, mode: 0o700 });
  const legacy = path.join(legacyDirectory, "junban.db");
  const before = await runFixture("createLegacySqlJsImage", legacy);
  const apiToken = token();
  const port = await unusedPort();
  const authority = {
    legacyDirectory,
    serverDirectory,
    resources: path.join(artifact.resources, "frontend"),
    registry: path.join(artifact.resources, "sources.json"),
  };
  const run = await start(artifact, { data, port, apiToken, authority });
  let current;
  try {
    const artifactText = await (await request(port, apiToken, "/api/backup/complete")).text();
    const backup = JSON.parse(artifactText);
    if (backup.checksum !== before.checksum || !exactFlatRecord(backup.inventory, before.inventory))
      throw new Error("sql.js cutover inventory did not match complete backup projection");
    const task = await json(await request(port, apiToken, "/api/tasks/legacy-task"), 200);
    await json(
      await request(port, apiToken, `/api/tasks/${encodeURIComponent(task.id)}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "junban-1.3.123456789012345678903",
        },
        body: JSON.stringify({ status: "completed" }),
      }),
      200,
    );
    run.child.kill("SIGKILL");
    await waitForExit(run.child, "post-cutover sidecar");
    current = new Map();
    for (const name of ["junban.db", "junban.db-wal", "junban.db-shm"]) {
      const candidate = path.join(serverDirectory, name);
      if (await fileExists(candidate)) current.set(name, await readFile(candidate));
    }
    if (!current.has("junban.db") || current.size !== 3)
      throw new Error("Post-cutover SQLite generation did not retain DB/WAL/SHM evidence");
  } finally {
    if (run.child.exitCode === null && run.child.signalCode === null) run.child.kill("SIGKILL");
  }
  const recoveryEnv = sidecarEnvironment({
    manifest: artifact.manifest,
    data,
    port: await unusedPort(),
    apiToken: token(),
    authority,
    frontend: path.join(artifact.resources, "frontend"),
    registry: path.join(artifact.resources, "sources.json"),
  });
  recoveryEnv.JUNBAN_DESKTOP_SIDECAR_OPERATION = "recover-pre-cutover";
  delete recoveryEnv.API_TOKEN;
  const recovery = spawn(artifact.executable, [path.join(artifact.resources, "server.mjs")], {
    cwd: artifact.resources,
    env: recoveryEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });
  recovery.stderr.resume();
  const resultPromise = waitForProtocol(recovery, {
    protocol: artifact.manifest.protocol,
    buildVersion: artifact.manifest.appVersion,
  });
  recovery.stdin.write(DESKTOP_SERVER_ADMIT_FRAME);
  const result = await resultPromise;
  const exited = await waitForExit(recovery, "explicit rollback");
  if (result.kind !== "recovery-complete" || exited.code !== 0)
    throw new Error("Explicit rollback did not complete");
  const archives = await readdir(
    path.join(legacyDirectory, "backups", "desktop-authority-v1", "explicit-recovery"),
  );
  if (archives.length !== 1) throw new Error("Explicit rollback archive was not created");
  for (const [name, bytes] of current) {
    if (
      !(
        await readFile(
          path.join(
            legacyDirectory,
            "backups",
            "desktop-authority-v1",
            "explicit-recovery",
            archives[0],
            name,
          ),
        )
      ).equals(bytes)
    )
      throw new Error("Explicit rollback archive did not preserve post-cutover generation");
  }
  const restored = await start(artifact, {
    data,
    port: await unusedPort(),
    apiToken: token(),
    authority,
  });
  try {
    const task = await json(
      await request(
        Number(restored.env.API_PORT),
        restored.env.API_TOKEN,
        "/api/tasks/legacy-task",
      ),
      200,
    );
    if (task.status !== "pending")
      throw new Error("Explicit acknowledgement did not restore pre-cutover state");
  } finally {
    await stop(restored, artifact.manifest.protocol);
  }
}

async function exerciseBackupBoundary(artifact, rootDirectory) {
  const sourceData = path.join(rootDirectory, "backup-source");
  const targetData = path.join(rootDirectory, "backup-target");
  await Promise.all([
    mkdir(sourceData, { recursive: true, mode: 0o700 }),
    mkdir(targetData, { recursive: true, mode: 0o700 }),
  ]);
  const sourceToken = token();
  const source = await start(artifact, {
    data: sourceData,
    port: await unusedPort(),
    apiToken: sourceToken,
  });
  let backup;
  try {
    await json(
      await request(Number(source.env.API_PORT), sourceToken, "/api/tasks", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "junban-1.4.123456789012345678904",
        },
        body: JSON.stringify({ title: "Backup boundary runtime task" }),
      }),
      201,
    );
    backup = await (
      await request(Number(source.env.API_PORT), sourceToken, "/api/backup/complete")
    ).text();
  } finally {
    await stop(source, artifact.manifest.protocol);
  }
  const nativeDirectory = path.join(targetData, "desktop-runtime");
  await mkdir(nativeDirectory, { recursive: true, mode: 0o700 });
  const config = Buffer.from('{"format":"fixture-config"}\n');
  const autostart = Buffer.from('{"enabled":true}\n');
  await writeFile(path.join(nativeDirectory, "runtime-config.json"), config, { mode: 0o600 });
  await writeFile(path.join(nativeDirectory, "api-token.json"), Buffer.from("fixture-token\n"), {
    mode: 0o600,
  });
  await writeFile(path.join(targetData, "modeled-autostart.json"), autostart, { mode: 0o600 });
  const targetToken = token();
  const target = await start(artifact, {
    data: targetData,
    port: await unusedPort(),
    apiToken: targetToken,
  });
  try {
    const restored = await request(
      Number(target.env.API_PORT),
      targetToken,
      "/api/backup/complete",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "junban-1.5.123456789012345678905",
        },
        body: backup,
      },
    );
    await json(restored, 200);
  } finally {
    await stop(target, artifact.manifest.protocol);
  }
  if (
    !(await readFile(path.join(nativeDirectory, "runtime-config.json"))).equals(config) ||
    !(await readFile(path.join(targetData, "modeled-autostart.json"))).equals(autostart)
  )
    throw new Error("Complete backup crossed the native runtime authority boundary");
  const restarted = await start(artifact, {
    data: targetData,
    port: await unusedPort(),
    apiToken: targetToken,
  });
  try {
    if ((await request(Number(restarted.env.API_PORT), targetToken, "/api/tasks")).status !== 200)
      throw new Error("Restored runtime did not restart cleanly");
  } finally {
    await stop(restarted, artifact.manifest.protocol);
  }
}

async function main() {
  const artifact = await verifyArtifact(preparedArtifactPath());
  const disposable = await privateDisposableDirectory();
  try {
    await exerciseAbruptParent(artifact, disposable);
    await exerciseHostedAndClients(artifact, disposable);
    await exerciseCutoverAndRollback(artifact, disposable);
    await exerciseBackupBoundary(artifact, disposable);
    console.log(`Unified desktop runtime acceptance passed for ${artifact.manifest.target}`);
  } finally {
    await rm(disposable, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await main();
