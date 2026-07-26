#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  defaultRustTarget,
  rustTargetsForRuntime,
  verifyManifestFiles,
} from "./build-desktop-server.mjs";
import {
  classifyEarlyEofStdout,
  formatEarlyEofDiagnostic,
  MAX_PROTOCOL_BYTES,
  parseMessage,
} from "./desktop-server-early-eof-diagnostic.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXIT_TIMEOUT_MS = 15_000;
const DESKTOP_SERVER_ADMIT_FRAME = '{"kind":"admit","protocol":2}\n';

function artifactDirectory() {
  const targetIndex = process.argv.indexOf("--target");
  const target = targetIndex >= 0 ? process.argv[targetIndex + 1] : undefined;
  const directoryIndex = process.argv.indexOf("--artifact");
  if (directoryIndex >= 0) return path.resolve(process.argv[directoryIndex + 1]);
  if (target) return path.join(root, ".desktop-server", target);
  return path.join(root, ".desktop-server", defaultRustTarget());
}

async function unusedPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not allocate a loopback port"));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function privateDisposableDirectory() {
  const cacheRoot = process.env.XDG_CACHE_HOME
    ? path.resolve(process.env.XDG_CACHE_HOME)
    : path.join(os.homedir(), ".cache");
  if (cacheRoot === "/tmp" || cacheRoot.startsWith("/tmp/")) {
    throw new Error("Desktop-server smoke data must not use /tmp");
  }
  await mkdir(cacheRoot, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(path.join(cacheRoot, "junban-desktop-server-test-"));
  if (process.platform !== "win32") await chmod(directory, 0o700);
  return directory;
}

function boundedExit(child, label) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${label} did not exit within ${EXIT_TIMEOUT_MS}ms`));
    }, EXIT_TIMEOUT_MS);
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal });
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

function throwProtocolError(message) {
  if (message.kind === "error") {
    throw new Error(`Desktop-server protocol error ${message.kind}/${message.code}`);
  }
}

function waitForMessage(child, manifest) {
  return new Promise((resolve, reject) => {
    let stdout = Buffer.alloc(0);
    const timeout = setTimeout(
      () => reject(new Error("Timed out waiting for desktop-server message")),
      15_000,
    );
    const onData = (chunk) => {
      stdout = Buffer.concat([stdout, chunk]);
      if (stdout.byteLength > MAX_PROTOCOL_BYTES) {
        cleanup();
        reject(new Error("Desktop-server protocol output exceeded its bound"));
        return;
      }
      const newline = stdout.indexOf(0x0a);
      if (newline < 0) return;
      const trailing = stdout.subarray(newline + 1);
      if (trailing.byteLength > 0) {
        cleanup();
        reject(new Error("Desktop-server emitted unexpected protocol output"));
        return;
      }
      try {
        const message = parseMessage(stdout.subarray(0, newline).toString("utf8"), manifest);
        cleanup();
        resolve(message);
      } catch (error) {
        cleanup();
        reject(error);
      }
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error(`Desktop server exited before readiness (code ${code})`));
    };
    const cleanup = () => {
      clearTimeout(timeout);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
    };
    child.stdout.on("data", onData);
    child.once("exit", onExit);
  });
}

function spawnServer(
  executable,
  resources,
  manifest,
  dataDirectory,
  port,
  protocol = manifest.protocol,
) {
  const token = randomBytes(32).toString("hex");
  const database = path.join(dataDirectory, "junban.db");
  const owner = path.join(dataDirectory, "owner.lock");
  const child = spawn(executable, [path.join(resources, "server.mjs")], {
    cwd: resources,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      JUNBAN_DESKTOP_SIDECAR: "1",
      JUNBAN_DESKTOP_SIDECAR_PROTOCOL: String(protocol),
      JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION: manifest.appVersion,
      JUNBAN_DESKTOP_OWNER_LOCK: owner,
      DB_PATH: database,
      STORAGE_MODE: "sqlite",
      API_HOST: "127.0.0.1",
      API_PORT: String(port),
      API_TOKEN: token,
      API_SERVE_FRONTEND: "true",
      FRONTEND_DIST_PATH: path.join(resources, "frontend"),
      PLUGIN_DIR: path.join(dataDirectory, "plugins"),
      PLUGIN_REGISTRY_URL: path.join(resources, "sources.json"),
      LOG_LEVEL: "error",
    },
  });
  child.stderr.resume();
  return { child, database, owner, token };
}

function admit(child) {
  child.stdin.write(DESKTOP_SERVER_ADMIT_FRAME);
}

async function assertListenerClosed(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1_000) });
  } catch {
    return;
  }
  throw new Error(`Desktop-server listener ${port} remained reachable after exit`);
}

async function inspectRuntime(executable, resources, manifest) {
  const child = spawn(
    executable,
    [
      "-p",
      "JSON.stringify({version:process.versions.node,modules:process.versions.modules,platform:process.platform,arch:process.arch})",
    ],
    { cwd: resources, stdio: ["ignore", "pipe", "pipe"] },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const exit = await boundedExit(child, "staged Node metadata probe");
  if (exit.code !== 0)
    throw new Error(`Staged Node metadata probe failed: ${stderr.slice(-2_000)}`);
  const metadata = JSON.parse(stdout);
  const expectedTarget = rustTargetsForRuntime(metadata.platform, metadata.arch);
  if (
    metadata.version !== manifest.node.version ||
    metadata.modules !== manifest.node.moduleAbi ||
    manifest.addon?.moduleAbi !== metadata.modules ||
    !expectedTarget.includes(manifest.target)
  ) {
    throw new Error("Staged Node target/version/ABI does not match the artifact manifest");
  }
}

async function inspectBuiltinPlugins(executable, resources) {
  const probe = [
    'import fs from "node:fs/promises";',
    'import path from "node:path";',
    'import { pathToFileURL } from "node:url";',
    'const root = path.join(process.cwd(), "plugins", "builtin");',
    "const ids = (await fs.readdir(root)).sort();",
    "for (const id of ids) {",
    '  const manifest = JSON.parse(await fs.readFile(path.join(root, id, "manifest.json"), "utf8"));',
    '  if (manifest.id !== id || manifest.main !== "index.mjs") throw new Error(`Invalid manifest: ${id}`);',
    "  const plugin = await import(pathToFileURL(path.join(root, id, manifest.main)));",
    '  if (typeof plugin.default !== "function") throw new Error(`Invalid entry: ${id}`);',
    "}",
    "process.stdout.write(JSON.stringify(ids));",
  ].join("\n");
  const child = spawn(executable, ["--input-type=module", "-e", probe], {
    cwd: resources,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const exit = await boundedExit(child, "built-in plugin probe");
  if (exit.code !== 0) throw new Error(`Built-in plugin probe failed: ${stderr.slice(-2_000)}`);
  const ids = JSON.parse(stdout);
  if (!Array.isArray(ids) || ids.length === 0) throw new Error("No staged built-in plugins found");
}

async function inspectDatabase(executable, resources, database) {
  const probe = [
    'import { createRequire } from "node:module";',
    'import { pathToFileURL } from "node:url";',
    'const require = createRequire(pathToFileURL(process.cwd() + "/probe.mjs"));',
    'const Database = require("better-sqlite3");',
    "const db = new Database(process.argv[1], { readonly: true });",
    "const names = db.prepare(\"SELECT name FROM sqlite_master WHERE type = 'table'\").all().map((row) => row.name);",
    "process.stdout.write(JSON.stringify(names));",
    "db.close();",
  ].join("\n");
  const child = spawn(executable, ["--input-type=module", "-e", probe, database], {
    cwd: resources,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  const exit = await boundedExit(child, "SQLite migration probe");
  if (exit.code !== 0) throw new Error(`SQLite migration probe failed: ${stderr.slice(-2_000)}`);
  const tables = JSON.parse(stdout);
  if (!tables.includes("__drizzle_migrations") || !tables.includes("tasks")) {
    throw new Error("Disposable SQLite database does not contain applied Junban migrations");
  }
}

async function exerciseHealthyServer(executable, resources, manifest, dataDirectory, shutdownMode) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  const exitPromise = boundedExit(run.child, `${shutdownMode} desktop server`);
  try {
    const readyPromise = waitForMessage(run.child, manifest);
    admit(run.child);
    const ready = await readyPromise;
    throwProtocolError(ready);
    if (
      ready.kind !== "ready" ||
      ready.port !== port ||
      Object.keys(ready).sort().join(",") !== "buildVersion,kind,port,protocol"
    ) {
      throw new Error("Invalid desktop-server ready message");
    }

    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    if (health.status !== 200 || !(await health.json()).ok)
      throw new Error("Public health check failed");
    const denied = await fetch(`http://127.0.0.1:${port}/api/tasks`);
    if (denied.status !== 401) throw new Error("Protected API accepted an unauthenticated request");
    const tasks = await fetch(`http://127.0.0.1:${port}/api/tasks`, {
      headers: { Authorization: `Bearer ${run.token}` },
    });
    if (tasks.status !== 200) throw new Error(`Authenticated API failed with HTTP ${tasks.status}`);
    const frontend = await fetch(`http://127.0.0.1:${port}/`);
    const html = await frontend.text();
    if (frontend.status !== 200 || !html.toLowerCase().includes("<!doctype html")) {
      throw new Error("Staged frontend was not served");
    }
    await access(run.database);
    await inspectDatabase(executable, resources, run.database);

    if (shutdownMode === "explicit") {
      run.child.stdin.write(
        `${JSON.stringify({ kind: "shutdown", protocol: manifest.protocol })}\n`,
      );
    } else {
      run.child.stdin.end();
    }
    const exit = await exitPromise;
    if (exit.code !== 0 || exit.signal !== null) {
      throw new Error(`${shutdownMode} shutdown failed (code ${exit.code}, signal ${exit.signal})`);
    }
    await assertListenerClosed(port);
  } catch (error) {
    run.child.kill("SIGKILL");
    throw error;
  }
}

async function pathIsAbsent(file) {
  try {
    await access(file);
    return false;
  } catch {
    return true;
  }
}

async function listenerIsClosed(port) {
  try {
    await assertListenerClosed(port);
    return true;
  } catch {
    return false;
  }
}

async function exerciseEarlyEof(executable, resources, manifest, dataDirectory) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  let stdout = Buffer.alloc(0);
  let oversized = false;
  run.child.stdout.on("data", (chunk) => {
    if (oversized) return;
    const remaining = MAX_PROTOCOL_BYTES + 1 - stdout.byteLength;
    stdout = Buffer.concat([stdout, chunk.subarray(0, Math.max(0, remaining))]);
    if (stdout.byteLength > MAX_PROTOCOL_BYTES || chunk.byteLength > remaining) {
      oversized = true;
      run.child.kill("SIGKILL");
    }
  });
  const exitPromise = boundedExit(run.child, "early-EOF desktop server");
  run.child.stdin.end();
  let exit = { code: null, signal: null };
  try {
    exit = await exitPromise;
  } catch {
    run.child.kill("SIGKILL");
  }

  const stdoutState = classifyEarlyEofStdout(stdout, manifest, oversized);
  const databaseAbsent = await pathIsAbsent(run.database);
  const ownerAbsent =
    (await pathIsAbsent(run.owner)) && (await pathIsAbsent(`${run.owner}.sqlite`));
  const listenerClosed = await listenerIsClosed(port);
  if (
    exit.code !== 0 ||
    exit.signal !== null ||
    stdoutState.stdout !== "empty" ||
    !databaseAbsent ||
    !ownerAbsent ||
    !listenerClosed
  ) {
    throw new Error(
      formatEarlyEofDiagnostic({
        exit,
        stdout,
        manifest,
        oversized,
        databaseAbsent,
        ownerAbsent,
        listenerClosed,
      }),
    );
  }
}

async function exercisePreAdmissionControlExit(
  executable,
  resources,
  manifest,
  dataDirectory,
  payload,
  label,
) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  let stdout = Buffer.alloc(0);
  run.child.stdout.on("data", (chunk) => {
    stdout = Buffer.concat([stdout, chunk.subarray(0, MAX_PROTOCOL_BYTES + 1 - stdout.byteLength)]);
  });
  const exitPromise = boundedExit(run.child, label);
  run.child.stdin.end(payload);
  const exit = await exitPromise;
  if (
    exit.code !== 0 ||
    exit.signal !== null ||
    stdout.byteLength !== 0 ||
    !(await pathIsAbsent(run.database)) ||
    !(await pathIsAbsent(run.owner)) ||
    !(await pathIsAbsent(`${run.owner}.sqlite`))
  ) {
    throw new Error(`${label} did not terminate cleanly without pre-admission effects`);
  }
  await assertListenerClosed(port);
}

async function exerciseCoalescedPostAdmissionShutdown(
  executable,
  resources,
  manifest,
  dataDirectory,
  shutdown,
) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  run.child.stdout.resume();
  const exitPromise = boundedExit(run.child, "coalesced post-admission shutdown");
  run.child.stdin.end(`${DESKTOP_SERVER_ADMIT_FRAME}${shutdown}`);
  const exit = await exitPromise;
  if (exit.code !== 0 || exit.signal !== null) {
    throw new Error("Coalesced post-admission shutdown did not terminate cleanly");
  }
  await assertListenerClosed(port);
}

async function exerciseCoalescedPostAdmissionDuplicate(
  executable,
  resources,
  manifest,
  dataDirectory,
) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  const messagePromise = waitForMessage(run.child, manifest);
  const exitPromise = boundedExit(run.child, "coalesced post-admission duplicate");
  run.child.stdin.end(`${DESKTOP_SERVER_ADMIT_FRAME}${DESKTOP_SERVER_ADMIT_FRAME}`);
  const message = await messagePromise;
  const exit = await exitPromise;
  if (message.kind !== "error" || message.code !== "CONTROL_INVALID" || exit.code === 0) {
    throw new Error("Coalesced post-admission duplicate did not fail closed");
  }
  await assertListenerClosed(port);
}

async function exerciseSplitPostAdmissionControl(
  executable,
  resources,
  manifest,
  dataDirectory,
  control,
  expectedCode,
) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  const readyPromise = waitForMessage(run.child, manifest);
  const exitPromise = boundedExit(run.child, "split post-admission control");
  const boundary = Math.floor(control.length / 2);
  run.child.stdin.write(`${DESKTOP_SERVER_ADMIT_FRAME}${control.slice(0, boundary)}`);
  const ready = await readyPromise;
  if (ready.kind !== "ready") throw new Error("Split post-admission fixture did not become ready");

  if (expectedCode) {
    const errorPromise = waitForMessage(run.child, manifest);
    run.child.stdin.end(control.slice(boundary));
    const message = await errorPromise;
    const exit = await exitPromise;
    if (message.kind !== "error" || message.code !== expectedCode || exit.code === 0) {
      throw new Error(`Split post-admission control did not fail with ${expectedCode}`);
    }
  } else {
    run.child.stdin.end(control.slice(boundary));
    const exit = await exitPromise;
    if (exit.code !== 0 || exit.signal !== null) {
      throw new Error("Split post-admission shutdown did not terminate cleanly");
    }
  }
  await assertListenerClosed(port);
}

async function exerciseRejectedPreAdmissionControl(
  executable,
  resources,
  manifest,
  dataDirectory,
  payload,
  expectedCode,
) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  const messagePromise = waitForMessage(run.child, manifest);
  const exitPromise = boundedExit(run.child, `rejected ${expectedCode} control`);
  run.child.stdin.end(payload);
  const message = await messagePromise;
  const exit = await exitPromise;
  if (message.kind !== "error" || message.code !== expectedCode || exit.code === 0) {
    throw new Error(`Invalid pre-admission control did not fail with ${expectedCode}`);
  }
  if (
    !(await pathIsAbsent(run.database)) ||
    !(await pathIsAbsent(run.owner)) ||
    !(await pathIsAbsent(`${run.owner}.sqlite`))
  ) {
    throw new Error(`Invalid pre-admission control created owner or database state`);
  }
  await assertListenerClosed(port);
}

async function exercisePostAdmissionInvalidControl(executable, resources, manifest, dataDirectory) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  const readyPromise = waitForMessage(run.child, manifest);
  const exitPromise = boundedExit(run.child, "post-admission invalid control");
  admit(run.child);
  const ready = await readyPromise;
  if (ready.kind !== "ready") throw new Error("Post-admission fixture did not become ready");
  const errorPromise = waitForMessage(run.child, manifest);
  run.child.stdin.end("not-json\n");
  const message = await errorPromise;
  const exit = await exitPromise;
  if (message.kind !== "error" || message.code !== "CONTROL_INVALID" || exit.code === 0) {
    throw new Error("Post-admission malformed control did not fail closed");
  }
  await assertListenerClosed(port);
}

async function exerciseRecoveryEarlyEof(
  executable,
  resources,
  manifest,
  dataDirectory,
  sourceDatabase,
) {
  const legacy = path.join(dataDirectory, "ASF Junban");
  const server = path.join(legacy, "server");
  const backupDirectory = path.join(legacy, "backups", "desktop-authority-v1");
  const backup = path.join(backupDirectory, "junban.db.pre-cutover.db");
  await mkdir(server, { recursive: true, mode: 0o700 });
  await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
  await copyFile(sourceDatabase, backup);
  const backupBytes = await readFile(backup);
  const backupSha256 = createHash("sha256").update(backupBytes).digest("hex");
  await writeFile(
    path.join(server, "storage-authority.json"),
    `${JSON.stringify({
      format: "junban-desktop-storage-authority",
      version: 1,
      protocol: 1,
      createdByBuildVersion: manifest.appVersion,
      source: "legacy-final",
      sourceSha256: backupSha256,
      backup: "junban.db.pre-cutover.db",
    })}\n`,
    { mode: 0o600 },
  );
  const database = path.join(server, "junban.db");
  await copyFile(sourceDatabase, database);
  const databaseBefore = await readFile(database);
  const port = await unusedPort();
  const child = spawn(executable, [path.join(resources, "server.mjs")], {
    cwd: resources,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      JUNBAN_DESKTOP_SIDECAR: "1",
      JUNBAN_DESKTOP_SIDECAR_PROTOCOL: String(manifest.protocol),
      JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION: manifest.appVersion,
      JUNBAN_DESKTOP_SIDECAR_OPERATION: "recover-pre-cutover",
      JUNBAN_DESKTOP_LEGACY_DB_DIR: legacy,
      JUNBAN_DESKTOP_SERVER_DB_DIR: server,
      JUNBAN_DESKTOP_OWNER_LOCK: path.join(server, "owner.lock"),
      STORAGE_MODE: "sqlite",
      DB_PATH: database,
      API_PORT: String(port),
    },
  });
  child.stderr.resume();
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  const exitPromise = boundedExit(child, "pre-admission recovery EOF");
  child.stdin.end();
  const exit = await exitPromise;
  if (
    exit.code !== 0 ||
    exit.signal !== null ||
    stdout !== "" ||
    !(await readFile(database)).equals(databaseBefore) ||
    !(await pathIsAbsent(path.join(server, "owner.lock"))) ||
    !(await pathIsAbsent(path.join(server, "owner.lock.sqlite"))) ||
    !(await pathIsAbsent(path.join(server, "explicit-recovery.json")))
  ) {
    throw new Error("Pre-admission recovery EOF caused owner or database effects");
  }
  await assertListenerClosed(port);
}

async function exerciseRecovery(executable, resources, manifest, dataDirectory, sourceDatabase) {
  const legacy = path.join(dataDirectory, "ASF Junban");
  const server = path.join(legacy, "server");
  const backupDirectory = path.join(legacy, "backups", "desktop-authority-v1");
  const backup = path.join(backupDirectory, "junban.db.pre-cutover.db");
  await mkdir(server, { recursive: true, mode: 0o700 });
  await mkdir(backupDirectory, { recursive: true, mode: 0o700 });
  await copyFile(sourceDatabase, backup);
  const backupBytes = await readFile(backup);
  const backupSha256 = createHash("sha256").update(backupBytes).digest("hex");
  await writeFile(
    path.join(server, "storage-authority.json"),
    `${JSON.stringify({
      format: "junban-desktop-storage-authority",
      version: 1,
      protocol: 1,
      createdByBuildVersion: manifest.appVersion,
      source: "legacy-final",
      sourceSha256: backupSha256,
      backup: "junban.db.pre-cutover.db",
    })}\n`,
    { mode: 0o600 },
  );
  const current = new Map([
    ["junban.db", Buffer.from("post-cutover main")],
    ["junban.db-wal", Buffer.from("post-cutover wal")],
    ["junban.db-shm", Buffer.from("post-cutover shm")],
  ]);
  for (const [name, bytes] of current) {
    await writeFile(path.join(server, name), bytes, { mode: 0o600 });
  }

  const occupiedListener = net.createServer();
  await new Promise((resolve, reject) => {
    occupiedListener.once("error", reject);
    occupiedListener.listen(0, "127.0.0.1", resolve);
  });
  const occupiedAddress = occupiedListener.address();
  if (!occupiedAddress || typeof occupiedAddress === "string") {
    occupiedListener.close();
    throw new Error("Could not occupy a recovery smoke-test port");
  }

  const recoveryEnvironment = { ...process.env };
  for (const name of ["API_TOKEN", "FRONTEND_DIST_PATH", "PLUGIN_DIR", "PLUGIN_REGISTRY_URL"]) {
    delete recoveryEnvironment[name];
  }
  const child = spawn(executable, [path.join(resources, "server.mjs")], {
    cwd: resources,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...recoveryEnvironment,
      NODE_ENV: "production",
      JUNBAN_DESKTOP_SIDECAR: "1",
      JUNBAN_DESKTOP_SIDECAR_PROTOCOL: String(manifest.protocol),
      JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION: manifest.appVersion,
      JUNBAN_DESKTOP_SIDECAR_OPERATION: "recover-pre-cutover",
      JUNBAN_DESKTOP_LEGACY_DB_DIR: legacy,
      JUNBAN_DESKTOP_SERVER_DB_DIR: server,
      JUNBAN_DESKTOP_OWNER_LOCK: path.join(server, "owner.lock"),
      STORAGE_MODE: "sqlite",
      DB_PATH: path.join(server, "junban.db"),
      API_PORT: String(occupiedAddress.port),
    },
  });
  child.stderr.resume();
  const exitPromise = boundedExit(child, "one-shot desktop recovery");
  try {
    const messagePromise = waitForMessage(child, manifest);
    admit(child);
    const message = await messagePromise;
    throwProtocolError(message);
    if (
      message.kind !== "recovery-complete" ||
      Object.keys(message).sort().join(",") !== "buildVersion,kind,protocol"
    ) {
      throw new Error("Invalid one-shot recovery response");
    }
    const exit = await exitPromise;
    if (exit.code !== 0 || exit.signal !== null) {
      throw new Error(`One-shot recovery failed (code ${exit.code}, signal ${exit.signal})`);
    }
    if (!(await readFile(path.join(server, "junban.db"))).equals(backupBytes)) {
      throw new Error("One-shot recovery did not publish the verified backup bytes");
    }
    for (const name of ["junban.db-wal", "junban.db-shm", "explicit-recovery.json"]) {
      try {
        await access(path.join(server, name));
        throw new Error(`One-shot recovery retained ${name}`);
      } catch (error) {
        if (error instanceof Error && error.message.includes("retained")) throw error;
      }
    }
    const archiveRoot = path.join(backupDirectory, "explicit-recovery");
    const archives = await readdir(archiveRoot);
    if (archives.length !== 1) throw new Error("One-shot recovery archive count is invalid");
    for (const [name, bytes] of current) {
      if (!(await readFile(path.join(archiveRoot, archives[0], name))).equals(bytes)) {
        throw new Error(`One-shot recovery archive mismatch: ${name}`);
      }
    }
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  } finally {
    await new Promise((resolve, reject) => {
      occupiedListener.close((error) => (error ? reject(error) : resolve()));
    });
  }
}

async function exerciseProtocolMismatch(executable, resources, manifest, dataDirectory) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(
    executable,
    resources,
    manifest,
    dataDirectory,
    port,
    manifest.protocol + 1,
  );
  const exitPromise = boundedExit(run.child, "protocol-mismatch desktop server");
  const message = await waitForMessage(run.child, manifest);
  if (message.kind !== "error" || message.code !== "PROTOCOL_MISMATCH") {
    run.child.kill("SIGKILL");
    throw new Error("Mismatched protocol did not fail with PROTOCOL_MISMATCH");
  }
  const exit = await exitPromise;
  if (exit.code === 0) throw new Error("Mismatched protocol exited successfully");
  try {
    await access(run.database);
    throw new Error("Mismatched protocol created a database before validation");
  } catch (error) {
    if (error instanceof Error && error.message.includes("before validation")) throw error;
  }
  await assertListenerClosed(port);
}

const artifact = artifactDirectory();
const manifest = JSON.parse(await readFile(path.join(artifact, "manifest.json"), "utf8"));
if (manifest.protocol !== 2 || manifest.compatibility?.protocol !== 2) {
  throw new Error("Desktop-server staged smoke requires wire protocol 2");
}
await verifyManifestFiles(artifact, manifest);
const executableEntry = manifest.files.find((entry) =>
  entry.path.startsWith("bin/junban-desktop-server-"),
);
if (!executableEntry) throw new Error("Staged Node executable is missing from the manifest");
const executable = path.join(artifact, ...executableEntry.path.split("/"));
const resources = path.join(artifact, "resources", "desktop-server");
const disposable = await privateDisposableDirectory();
try {
  await inspectRuntime(executable, resources, manifest);
  await inspectBuiltinPlugins(executable, resources);
  await exerciseHealthyServer(
    executable,
    resources,
    manifest,
    path.join(disposable, "explicit"),
    "explicit",
  );
  await exerciseHealthyServer(executable, resources, manifest, path.join(disposable, "eof"), "EOF");
  await exerciseEarlyEof(executable, resources, manifest, path.join(disposable, "early-eof"));
  const shutdown = `${JSON.stringify({ kind: "shutdown", protocol: manifest.protocol })}\n`;
  await exercisePreAdmissionControlExit(
    executable,
    resources,
    manifest,
    path.join(disposable, "pre-admit-shutdown"),
    shutdown,
    "pre-admission shutdown",
  );
  await exerciseCoalescedPostAdmissionShutdown(
    executable,
    resources,
    manifest,
    path.join(disposable, "coalesced-admit-shutdown"),
    shutdown,
  );
  await exerciseSplitPostAdmissionControl(
    executable,
    resources,
    manifest,
    path.join(disposable, "split-admit-shutdown"),
    shutdown,
    undefined,
  );
  await exerciseCoalescedPostAdmissionDuplicate(
    executable,
    resources,
    manifest,
    path.join(disposable, "coalesced-duplicate-admit"),
  );
  await exerciseSplitPostAdmissionControl(
    executable,
    resources,
    manifest,
    path.join(disposable, "split-duplicate-admit"),
    DESKTOP_SERVER_ADMIT_FRAME,
    "CONTROL_INVALID",
  );
  for (const [name, payload, code] of [
    ["malformed", "not-json\n", "CONTROL_INVALID"],
    [
      "wrong-protocol",
      `${JSON.stringify({ kind: "admit", protocol: manifest.protocol + 1 })}\n`,
      "PROTOCOL_MISMATCH",
    ],
    [
      "unknown",
      `${JSON.stringify({ kind: "unknown", protocol: manifest.protocol })}\n`,
      "CONTROL_INVALID",
    ],
    ["oversized", "x".repeat(MAX_PROTOCOL_BYTES + 1), "CONTROL_TOO_LARGE"],
  ]) {
    await exerciseRejectedPreAdmissionControl(
      executable,
      resources,
      manifest,
      path.join(disposable, `invalid-${name}`),
      payload,
      code,
    );
  }
  await exercisePostAdmissionInvalidControl(
    executable,
    resources,
    manifest,
    path.join(disposable, "post-admit-invalid"),
  );
  await exerciseRecoveryEarlyEof(
    executable,
    resources,
    manifest,
    path.join(disposable, "recovery-early-eof"),
    path.join(disposable, "explicit", "junban.db"),
  );
  await exerciseRecovery(
    executable,
    resources,
    manifest,
    path.join(disposable, "recovery"),
    path.join(disposable, "explicit", "junban.db"),
  );
  await exerciseProtocolMismatch(
    executable,
    resources,
    manifest,
    path.join(disposable, "mismatch"),
  );
  console.log(`Desktop-server staged smoke passed for ${manifest.target}`);
} finally {
  await rm(disposable, { recursive: true, force: true });
}
