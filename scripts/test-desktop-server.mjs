#!/usr/bin/env node
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  access,
  chmod,
  copyFile,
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
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAX_PROTOCOL_BYTES = 1_024;
const EXIT_TIMEOUT_MS = 15_000;

function artifactDirectory() {
  const targetIndex = process.argv.indexOf("--target");
  const target = targetIndex >= 0 ? process.argv[targetIndex + 1] : undefined;
  const directoryIndex = process.argv.indexOf("--artifact");
  if (directoryIndex >= 0) return path.resolve(process.argv[directoryIndex + 1]);
  if (target) return path.join(root, ".desktop-server", target);
  const hostTarget =
    process.platform === "linux" && process.arch === "x64"
      ? "x86_64-unknown-linux-gnu"
      : process.platform === "darwin" && process.arch === "arm64"
        ? "aarch64-apple-darwin"
        : process.platform === "darwin" && process.arch === "x64"
          ? "x86_64-apple-darwin"
          : process.platform === "win32" && process.arch === "x64"
            ? "x86_64-pc-windows-msvc"
            : null;
  if (!hostTarget)
    throw new Error(`Unsupported smoke-test host: ${process.platform}/${process.arch}`);
  return path.join(root, ".desktop-server", hostTarget);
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

async function verifyArtifactManifest(artifact, manifest) {
  const actual = [];
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(artifact, absolute).split(path.sep).join("/");
      const details = await lstat(absolute);
      if (details.isSymbolicLink())
        throw new Error(`Staged artifact contains symlink: ${relative}`);
      if (details.isDirectory()) await visit(absolute);
      else if (details.isFile() && relative !== "manifest.json") actual.push(relative);
      else if (!details.isFile()) throw new Error(`Unexpected staged artifact entry: ${relative}`);
    }
  }
  await visit(artifact);
  actual.sort((left, right) => Buffer.from(left).compare(Buffer.from(right)));
  const listed = manifest.files.map((entry) => entry.path);
  if (
    actual.length !== listed.length ||
    actual.some((entry, index) => entry !== listed[index]) ||
    new Set(listed).size !== listed.length
  ) {
    throw new Error("Staged artifact does not match its sorted manifest inventory");
  }
  for (const entry of manifest.files) {
    const absolute = path.join(artifact, ...entry.path.split("/"));
    const details = await stat(absolute);
    const digest = createHash("sha256")
      .update(await readFile(absolute))
      .digest("hex");
    const mode = details.mode & 0o777;
    if (
      (mode & 0o002) !== 0 ||
      mode !== entry.mode ||
      details.size !== entry.size ||
      digest !== entry.sha256
    ) {
      throw new Error(`Staged artifact verification failed: ${entry.path}`);
    }
  }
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

function parseMessage(line, manifest) {
  if (Buffer.byteLength(line, "utf8") > MAX_PROTOCOL_BYTES) {
    throw new Error("Desktop-server protocol line exceeded its bound");
  }
  const value = JSON.parse(line);
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Desktop-server protocol message must be an object");
  }
  if (value.protocol !== manifest.protocol || value.buildVersion !== manifest.appVersion) {
    throw new Error("Desktop-server protocol/build compatibility mismatch");
  }
  return value;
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
  const child = spawn(executable, [path.join(resources, "server.mjs")], {
    cwd: resources,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      NODE_ENV: "production",
      JUNBAN_DESKTOP_SIDECAR: "1",
      JUNBAN_DESKTOP_SIDECAR_PROTOCOL: String(protocol),
      JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION: manifest.appVersion,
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
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-8_192);
  });
  return { child, database, token, stderr: () => stderr };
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
  const expectedTarget =
    metadata.platform === "linux" && metadata.arch === "x64"
      ? ["x86_64-unknown-linux-gnu", "x86_64-unknown-linux-musl"]
      : metadata.platform === "darwin" && metadata.arch === "arm64"
        ? ["aarch64-apple-darwin"]
        : metadata.platform === "darwin" && metadata.arch === "x64"
          ? ["x86_64-apple-darwin"]
          : metadata.platform === "win32" && metadata.arch === "x64"
            ? ["x86_64-pc-windows-msvc"]
            : [];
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
    const ready = await waitForMessage(run.child, manifest);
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
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\n${run.stderr()}`.trim(),
    );
  }
}

async function exerciseEarlyEof(executable, resources, manifest, dataDirectory) {
  await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
  const port = await unusedPort();
  const run = spawnServer(executable, resources, manifest, dataDirectory, port);
  let stdout = "";
  run.child.stdout.setEncoding("utf8").on("data", (chunk) => {
    stdout = `${stdout}${chunk}`;
    if (Buffer.byteLength(stdout) > MAX_PROTOCOL_BYTES) run.child.kill("SIGKILL");
  });
  const exitPromise = boundedExit(run.child, "early-EOF desktop server");
  run.child.stdin.end();
  const exit = await exitPromise;
  if (exit.code !== 0 || exit.signal !== null || stdout !== "") {
    throw new Error(`Early EOF did not exit cleanly before readiness: ${run.stderr()}`);
  }
  try {
    await access(run.database);
    throw new Error("Early EOF created a database before lifecycle creation");
  } catch (error) {
    if (error instanceof Error && error.message.includes("before lifecycle")) throw error;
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
      protocol: manifest.protocol,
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
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    stderr = `${stderr}${chunk}`.slice(-8_192);
  });
  const exitPromise = boundedExit(child, "one-shot desktop recovery");
  try {
    const message = await waitForMessage(child, manifest);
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
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${stderr}`.trim());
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
await verifyArtifactManifest(artifact, manifest);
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
