#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CONFIG_FORMAT = "junban-source-web-config";
const CONFIG_VERSION = 1;
const DEFAULT_PORT = 4822;
const TOKEN_PATTERN = /^jbn_[A-Za-z0-9_-]{43}$/;
const CONFIG_KEYS = [
  "format",
  "version",
  "apiToken",
  "apiHost",
  "apiPort",
  "allowedHosts",
  "allowedOrigins",
  "databasePath",
  "serveFrontend",
  "storageMode",
];

function fail(message) {
  throw new Error(message);
}

function parseArguments(argv) {
  let mode = "serve";
  let modeWasSet = false;
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (["init", "serve", "token", "status"].includes(argument) && !modeWasSet) {
      mode = argument;
      modeWasSet = true;
      continue;
    }
    if (!["--config", "--root", "--data"].includes(argument)) {
      fail(`Unexpected source-web argument: ${argument}`);
    }
    const value = argv[index + 1];
    if (!value || value.startsWith("--") || Object.hasOwn(options, argument.slice(2))) {
      fail(`Invalid source-web argument: ${argument}`);
    }
    options[argument.slice(2)] = value;
    index += 1;
  }
  if (!options.config || !options.root) {
    fail("Source-web runtime requires --config and --root.");
  }
  if (!options.data) {
    fail("Source-web runtime requires --data.");
  }
  return { mode, ...options };
}

function assertAbsoluteSafePath(value, label) {
  if (!path.isAbsolute(value) || value.includes("\0")) fail(`${label} must be an absolute path.`);
  return path.resolve(value);
}

function assertPrivateDirectory(directory, label) {
  const details = fs.lstatSync(directory);
  if (details.isSymbolicLink() || !details.isDirectory()) {
    fail(`${label} must be a plain directory, not a symbolic link.`);
  }
  if (typeof process.getuid === "function" && details.uid !== process.getuid()) {
    fail(`${label} must be owned by the current user.`);
  }
  if (process.platform !== "win32" && (details.mode & 0o777) !== 0o700) {
    fail(`${label} must have mode 0700.`);
  }
}

function ensurePrivateDirectory(directory, label) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  assertPrivateDirectory(directory, label);
}

function assertPrivateConfigFile(configPath) {
  const details = fs.lstatSync(configPath);
  if (details.isSymbolicLink() || !details.isFile()) {
    fail("Source-web config must be a plain file, not a symbolic link.");
  }
  if (typeof process.getuid === "function" && details.uid !== process.getuid()) {
    fail("Source-web config must be owned by the current user.");
  }
  if (process.platform !== "win32" && (details.mode & 0o777) !== 0o600) {
    fail("Source-web config must have mode 0600; refusing to expose the API token.");
  }
  if (details.size > 16 * 1024) {
    fail("Source-web config exceeds the 16 KiB size limit.");
  }
}

function validateConfig(value, expectedDataPath) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("Invalid source-web config.");
  const keys = Object.keys(value).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...CONFIG_KEYS].sort())) {
    fail("Source-web config has missing or unexpected fields.");
  }
  if (value.format !== CONFIG_FORMAT || value.version !== CONFIG_VERSION) {
    fail("Unsupported source-web config format or version.");
  }
  if (!TOKEN_PATTERN.test(value.apiToken)) fail("Source-web API token is invalid.");
  if (value.apiHost !== "127.0.0.1" || value.apiPort !== DEFAULT_PORT) {
    fail("Source-web config must use the supported loopback host and port.");
  }
  if (value.allowedHosts !== "localhost,127.0.0.1,::1") {
    fail("Source-web config has unsafe Host defaults.");
  }
  const expectedOrigins = `http://localhost:${DEFAULT_PORT},http://127.0.0.1:${DEFAULT_PORT}`;
  if (value.allowedOrigins !== expectedOrigins) {
    fail("Source-web config has unsafe origin defaults.");
  }
  if (value.serveFrontend !== true || value.storageMode !== "sqlite") {
    fail("Source-web config must serve the frontend with SQLite storage.");
  }
  const databasePath = assertAbsoluteSafePath(value.databasePath, "Source-web database path");
  if (expectedDataPath && databasePath !== expectedDataPath) {
    fail("Source-web config database path does not match its private data directory.");
  }
  return { ...value, databasePath };
}

function readConfig(configPath, expectedDataPath) {
  assertPrivateDirectory(path.dirname(configPath), "Source-web config directory");
  assertPrivateConfigFile(configPath);
  let value;
  try {
    value = JSON.parse(fs.readFileSync(configPath, "utf8"));
  } catch {
    fail("Source-web config is not valid JSON.");
  }
  return validateConfig(value, expectedDataPath);
}

function writeNewConfig(configPath, config) {
  const temporaryPath = path.join(
    path.dirname(configPath),
    `.source-web.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`,
  );
  try {
    fs.writeFileSync(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    fs.linkSync(temporaryPath, configPath);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}

function initialize(configPath, dataDirectory) {
  ensurePrivateDirectory(path.dirname(configPath), "Source-web config directory");
  ensurePrivateDirectory(dataDirectory, "Source-web data directory");
  const databasePath = path.join(dataDirectory, "junban.db");

  let configEntryExists = false;
  try {
    fs.lstatSync(configPath);
    configEntryExists = true;
  } catch (error) {
    if (!(error && typeof error === "object" && error.code === "ENOENT")) throw error;
  }
  if (configEntryExists) {
    const existing = readConfig(configPath, databasePath);
    console.log(`Reusing private source-web config at ${configPath}`);
    return existing;
  }

  const config = {
    format: CONFIG_FORMAT,
    version: CONFIG_VERSION,
    apiToken: `jbn_${crypto.randomBytes(32).toString("base64url")}`,
    apiHost: "127.0.0.1",
    apiPort: DEFAULT_PORT,
    allowedHosts: "localhost,127.0.0.1,::1",
    allowedOrigins: `http://localhost:${DEFAULT_PORT},http://127.0.0.1:${DEFAULT_PORT}`,
    databasePath,
    serveFrontend: true,
    storageMode: "sqlite",
  };
  writeNewConfig(configPath, config);
  assertPrivateConfigFile(configPath);
  console.log(`Created private source-web config at ${configPath}`);
  return config;
}

function assertSourceRoot(root) {
  const details = fs.lstatSync(root);
  if (details.isSymbolicLink() || !details.isDirectory()) {
    fail("Retained Junban source root must be a plain directory.");
  }
  return root;
}

function printStatus(configPath, root, config) {
  console.log(`Status: configured`);
  console.log(`URL: http://${config.apiHost}:${config.apiPort}`);
  console.log(`Config: ${configPath}`);
  console.log(`Data: ${config.databasePath}`);
  console.log(`Source: ${root}`);
  console.log("Token: run `junban-web token`");
}

async function serve(root, config) {
  const frontendPath = path.join(root, "dist");
  const frontendEntry = path.join(frontendPath, "index.html");
  const details = fs.lstatSync(frontendEntry);
  if (details.isSymbolicLink() || !details.isFile()) {
    fail(
      "Built frontend is missing or unsafe. Re-run ./install.sh --web from the retained checkout.",
    );
  }

  for (const name of [
    "VITE_API_TOKEN",
    "JUNBAN_SHARED_DESKTOP_AUTHORITY",
    "JUNBAN_DESKTOP_SIDECAR",
    "JUNBAN_DESKTOP_SIDECAR_PROTOCOL",
    "JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION",
    "JUNBAN_DESKTOP_SIDECAR_OPERATION",
    "JUNBAN_DESKTOP_LEGACY_DB_DIR",
    "JUNBAN_DESKTOP_SERVER_DB_DIR",
    "JUNBAN_DESKTOP_OWNER_LOCK",
  ]) {
    delete process.env[name];
  }

  Object.assign(process.env, {
    JUNBAN_PROFILE: "daily",
    STORAGE_MODE: config.storageMode,
    DB_PATH: config.databasePath,
    API_HOST: config.apiHost,
    API_PORT: String(config.apiPort),
    PORT: String(config.apiPort),
    API_TOKEN: config.apiToken,
    API_ALLOWED_HOSTS: config.allowedHosts,
    API_ALLOWED_ORIGINS: config.allowedOrigins,
    API_SERVE_FRONTEND: String(config.serveFrontend),
    FRONTEND_DIST_PATH: frontendPath,
    PLUGIN_DIR: path.join(root, "plugins"),
  });
  process.chdir(root);
  await import(pathToFileURL(path.join(root, "src", "server.ts")).href);
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const configPath = assertAbsoluteSafePath(options.config, "Source-web config path");
  const root = assertSourceRoot(assertAbsoluteSafePath(options.root, "Junban source root"));
  const dataDirectory = assertAbsoluteSafePath(options.data, "Source-web data directory");

  if (options.mode === "init") {
    initialize(configPath, dataDirectory);
    return;
  }

  assertPrivateDirectory(dataDirectory, "Source-web data directory");
  const config = readConfig(configPath, path.join(dataDirectory, "junban.db"));
  if (options.mode === "token") {
    process.stdout.write(`${config.apiToken}\n`);
    return;
  }
  if (options.mode === "status") {
    printStatus(configPath, root, config);
    return;
  }
  await serve(root, config);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
