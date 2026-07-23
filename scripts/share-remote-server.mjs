#!/usr/bin/env node
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  readPrivateFileSync,
  repairPrivateFileSync,
  writePrivateFileSync,
} from "../src/utils/private-fs.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_HOST_ENV_FILE = ".env.remote-server.local";
const DEFAULT_CLIENT_ENV_FILE = ".env.local";
const DEFAULT_API_PORT = "4822";
const VALID_PROFILES = new Set(["daily", "dev"]);
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function usage() {
  console.log(`Junban Remote Server helper

Usage:
  node scripts/share-remote-server.mjs host --host <lan-ip-or-tailnet-name>
  node scripts/share-remote-server.mjs start-host
  node scripts/share-remote-server.mjs client --url <host-url>

Package scripts:
  pnpm share:host -- --host mac.tailnet.ts.net
  pnpm share:host:start
  pnpm share:client -- --url http://mac.tailnet.ts.net:4822

Modes:
  host        Generate an ignored host config file with a strong API_TOKEN.
  start-host  Start the Hono API using the generated host config file.
  client      Configure a source-run frontend to use the host URL.

Common options:
  --config-file <path>    Env-style config file path to write/read.
  --dry-run               Print changes without writing files or starting the server.
  -h, --help              Show this help.

Host options:
  --host <host>           Allowed client host/IP/MagicDNS name. Repeat or comma-separate.
  --origin <origin>       Extra browser origin for separate frontend clients. Repeat or comma-separate.
  --url <url>             Client-facing root URL to print.
  --port <port>           API port. Default: ${DEFAULT_API_PORT}.
  --profile <daily|dev>   Runtime profile; SQLite stays in packaged AppData. Default: daily.
  --token <token>         Explicit API_TOKEN. Otherwise generated or reused.
  --reset-token           Rotate the generated token.
  --no-serve-frontend     Do not set API_SERVE_FRONTEND=true.

Client options:
  --url <url>             Host root URL or /api URL.
  --remove-vite-api-token Remove an existing VITE_API_TOKEN from the target env file.

Remote Server mode is single-owner remote access, not offline sync, multi-user auth, or collaboration.
The shared API token is full admin and must not be embedded as VITE_API_TOKEN.
Remove any old VITE_API_TOKEN before building a served Remote Server frontend.`);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function splitCsv(value) {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function unique(values) {
  return Array.from(new Set(values.filter(Boolean)));
}

function parseOptions(argv) {
  const options = { hosts: [], origins: [] };
  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i];
    if (arg === "-h" || arg === "--help") {
      options.help = true;
      continue;
    }
    if (arg === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (arg === "--reset-token") {
      options.resetToken = true;
      continue;
    }
    if (arg === "--serve-frontend") {
      options.serveFrontend = true;
      continue;
    }
    if (arg === "--no-serve-frontend") {
      options.serveFrontend = false;
      continue;
    }
    if (arg === "--remove-vite-api-token") {
      options.removeViteApiToken = true;
      continue;
    }
    if (!arg.startsWith("--")) fail(`Unexpected argument: ${arg}`);

    let value;
    const equalsIndex = arg.indexOf("=");
    if (equalsIndex >= 0) {
      value = arg.slice(equalsIndex + 1);
      arg = arg.slice(0, equalsIndex);
    } else {
      value = argv[i + 1];
      if (!value || value.startsWith("--")) fail(`Missing value for ${arg}`);
      i += 1;
    }

    switch (arg) {
      case "--config-file":
        options.envFile = value;
        break;
      case "--host":
      case "--hosts":
        options.hosts.push(...splitCsv(value).map(normalizeHostValue));
        break;
      case "--origin":
      case "--origins":
        options.origins.push(...splitCsv(value));
        break;
      case "--url":
        options.url = value;
        break;
      case "--port":
        options.port = value;
        break;
      case "--profile":
        options.profile = value;
        break;
      case "--token":
        options.token = value;
        break;
      default:
        fail(`Unknown option: ${arg}`);
    }
  }
  return options;
}

function normalizeHostValue(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return "";
  try {
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    return new URL(withScheme).hostname;
  } catch {
    return trimmed;
  }
}

function hasExplicitUrlPort(value) {
  const trimmed = String(value ?? "").trim();
  const withoutScheme = trimmed.replace(/^https?:\/\//i, "");
  const authority = withoutScheme.split(/[/?#]/, 1)[0] ?? "";
  return /:\d+$/.test(authority);
}

function normalizeServerRootUrl(value, port = DEFAULT_API_PORT) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return "";
  const hasScheme = /^https?:\/\//i.test(trimmed);
  const hasExplicitPort = hasExplicitUrlPort(trimmed);
  const withScheme = hasScheme ? trimmed : `http://${trimmed}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    fail(`Invalid URL: ${trimmed}`);
  }
  if (!url.port && !hasExplicitPort && (!hasScheme || url.protocol === "http:")) {
    url.port = String(port);
  }
  url.pathname = "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

function normalizeApiUrl(value, port = DEFAULT_API_PORT) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return "";
  const hasScheme = /^https?:\/\//i.test(trimmed);
  const hasExplicitPort = hasExplicitUrlPort(trimmed);
  const withScheme = hasScheme ? trimmed : `http://${trimmed}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    fail(`Invalid URL: ${trimmed}`);
  }
  if (!url.port && !hasExplicitPort && (!hasScheme || url.protocol === "http:")) {
    url.port = String(port);
  }
  const pathname = url.pathname.replace(/\/+$/, "");
  url.pathname = !pathname || pathname === "/" ? "/api" : pathname;
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/+$/, "");
}

function resolvePath(filePath) {
  return path.resolve(ROOT, filePath);
}

function parseEnvContent(content) {
  const values = {};
  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[match[1]] = value;
  }
  return values;
}

function readEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return {};
  return parseEnvContent(fs.readFileSync(filePath, "utf8"));
}

function readPrivateEnvFile(filePath) {
  if (!repairPrivateFileSync(filePath, { allowMissing: true })) return {};
  return parseEnvContent(String(readPrivateFileSync(filePath, "utf8")));
}

function findBuildTimeViteApiTokenSources() {
  const sources = [];
  if (String(process.env.VITE_API_TOKEN ?? "").trim()) {
    sources.push("current shell environment");
  }

  for (const entry of fs.readdirSync(ROOT)) {
    if (entry !== ".env" && !entry.startsWith(".env.")) continue;
    const filePath = path.join(ROOT, entry);
    if (!fs.statSync(filePath).isFile()) continue;
    const values = readEnvFile(filePath);
    if (String(values.VITE_API_TOKEN ?? "").trim()) sources.push(entry);
  }

  return sources;
}

function assertNoBuildTimeViteApiToken() {
  const sources = findBuildTimeViteApiTokenSources();
  if (sources.length === 0) return;
  fail(
    `Refusing Remote Server frontend setup because VITE_API_TOKEN is set in ${sources.join(", ")}. Remove it before building or serving the Remote Server frontend, then rebuild.`,
  );
}

function formatEnvValue(value) {
  const text = String(value ?? "");
  if (/^[A-Za-z0-9_/:.,@+%=-]+$/.test(text)) return text;
  return JSON.stringify(text);
}

function renderEnv(values, title) {
  const lines = [
    `# ${title}`,
    "# Generated by scripts/share-remote-server.mjs. Keep this file private.",
  ];
  for (const [key, value] of Object.entries(values)) {
    if (!ENV_KEY_RE.test(key)) fail(`Invalid environment key: ${key}`);
    lines.push(`${key}=${formatEnvValue(value)}`);
  }
  return `${lines.join("\n")}\n`;
}

function writeGeneratedEnvFile(filePath, values, dryRun, title) {
  const content = renderEnv(values, title);
  if (dryRun) {
    console.log(`Would write ${path.relative(ROOT, filePath)}:\n${content}`);
    return;
  }
  writePrivateFileSync(filePath, content, { encoding: "utf8" });
}

function updateEnvFile(filePath, values, options = {}) {
  const existingContent = repairPrivateFileSync(filePath, { allowMissing: true })
    ? String(readPrivateFileSync(filePath, "utf8"))
    : "";
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const keys = new Set(Object.keys(values));
  const removeKeys = new Set(options.removeKeys ?? []);
  const seen = new Set();
  const output = [];

  for (const line of lines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=.*$/);
    if (!match) {
      output.push(line);
      continue;
    }
    const key = match[1];
    if (removeKeys.has(key)) continue;
    if (keys.has(key)) {
      output.push(`${key}=${formatEnvValue(values[key])}`);
      seen.add(key);
      continue;
    }
    output.push(line);
  }

  const missing = Object.entries(values).filter(([key]) => !seen.has(key));
  if (missing.length > 0) {
    if (output.length > 0 && output[output.length - 1] !== "") output.push("");
    output.push("# Junban Remote Server client defaults. Do not put VITE_API_TOKEN here.");
    for (const [key, value] of missing) output.push(`${key}=${formatEnvValue(value)}`);
  }

  const content = `${output.join("\n").replace(/\n*$/, "")}\n`;
  if (options.dryRun) {
    console.log(`Would write ${path.relative(ROOT, filePath)}:\n${content}`);
    return;
  }
  writePrivateFileSync(filePath, content, { encoding: "utf8" });
}

function generateToken() {
  return `jbn_${crypto.randomBytes(32).toString("base64url")}`;
}

function packagedDesktopLegacyDirectory() {
  const home = process.env.HOME || process.env.USERPROFILE;
  let appDataRoot;
  if (process.platform === "win32") {
    appDataRoot = process.env.APPDATA || (home ? path.join(home, "AppData", "Roaming") : "");
  } else if (process.platform === "darwin") {
    appDataRoot = home ? path.join(home, "Library", "Application Support") : "";
  } else {
    appDataRoot = process.env.XDG_DATA_HOME || (home ? path.join(home, ".local", "share") : "");
  }
  if (!appDataRoot) fail("Unable to resolve the packaged Junban application-data directory.");
  return path.join(appDataRoot, "com.asf.junban", "ASF Junban");
}

function validatePort(port) {
  const numeric = Number(port);
  if (!Number.isInteger(numeric) || numeric < 1 || numeric > 65535) {
    fail(`Invalid API port: ${port}`);
  }
  return String(numeric);
}

function printRemoteServerWarnings() {
  console.log("\nImportant security model:");
  console.log("- Remote Server mode is centralized single-owner remote access, not offline sync.");
  console.log("- It owns the packaged AppData database; close the desktop app before starting it.");
  console.log("- The API token is shared full-admin access, including plugin/admin API actions.");
  console.log(
    "- Prefer Tailscale/WireGuard/private HTTPS; raw HTTP LAN exposes data and token to that network.",
  );
  console.log(
    "- Do not set VITE_API_TOKEN for Remote Server mode; static frontend bundles are public assets.",
  );
}

function runHost(options) {
  const envFile = resolvePath(options.envFile ?? DEFAULT_HOST_ENV_FILE);
  const existing = readPrivateEnvFile(envFile);
  const port = validatePort(options.port ?? existing.API_PORT ?? DEFAULT_API_PORT);
  const profile = options.profile ?? existing.JUNBAN_PROFILE ?? "daily";
  if (!VALID_PROFILES.has(profile)) fail(`Invalid profile: ${profile}. Expected daily or dev.`);

  const baseHosts = options.hosts.length > 0 ? options.hosts : splitCsv(existing.API_ALLOWED_HOSTS);
  const hosts = unique([...baseHosts, ...(options.url ? [normalizeHostValue(options.url)] : [])]);
  const origins = unique(
    options.origins.length > 0 ? options.origins : splitCsv(existing.API_ALLOWED_ORIGINS),
  );
  const token = options.resetToken
    ? generateToken()
    : (options.token ?? existing.API_TOKEN ?? generateToken());
  if (!token.trim()) fail("API_TOKEN must not be empty.");

  const serveFrontend =
    options.serveFrontend === undefined
      ? existing.API_SERVE_FRONTEND || "true"
      : options.serveFrontend
        ? "true"
        : "false";
  if (serveFrontend === "true") assertNoBuildTimeViteApiToken();

  const legacyDirectory = packagedDesktopLegacyDirectory();
  const values = {
    JUNBAN_PROFILE: profile,
    JUNBAN_SHARED_DESKTOP_AUTHORITY: "true",
    STORAGE_MODE: "sqlite",
    DB_PATH: path.join(legacyDirectory, "server", "junban.db"),
    API_HOST: "0.0.0.0",
    API_PORT: port,
    API_TOKEN: token,
    API_ALLOWED_HOSTS: hosts.join(","),
    API_ALLOWED_ORIGINS: origins.join(","),
    API_SERVE_FRONTEND: serveFrontend,
    FRONTEND_DIST_PATH: existing.FRONTEND_DIST_PATH ?? "./dist",
  };

  writeGeneratedEnvFile(envFile, values, options.dryRun, "Junban Remote Server host config");

  const clientRootUrl = options.url
    ? normalizeServerRootUrl(options.url, port)
    : hosts[0]
      ? normalizeServerRootUrl(`${hosts[0]}:${port}`, port)
      : `http://<host-or-tailnet-name>:${port}`;
  const envLabel = path.relative(ROOT, envFile);
  console.log(
    `Remote Server host config ${options.dryRun ? "would be written" : "written"}: ${envLabel}`,
  );
  if (hosts.length === 0) {
    console.log(
      "Warning: API_ALLOWED_HOSTS is empty. Add --host <LAN IP or Tailnet/MagicDNS name> before clients connect.",
    );
  }
  if (serveFrontend === "true" && !fs.existsSync(path.resolve(ROOT, values.FRONTEND_DIST_PATH))) {
    console.log(
      "Run `pnpm build` before starting if you want the host to serve the built frontend.",
    );
  }
  console.log("\nStart host:");
  console.log(
    `  pnpm share:host:start${envLabel === DEFAULT_HOST_ENV_FILE ? "" : ` -- --config-file ${envLabel}`}`,
  );
  console.log("\nClient setup:");
  console.log(`  Server URL: ${clientRootUrl}`);
  console.log(`  Access token: ${token}`);
  console.log(`  Source-run client helper: pnpm share:client -- --url ${clientRootUrl}`);
  printRemoteServerWarnings();
}

function runStartHost(options) {
  const envFile = resolvePath(options.envFile ?? DEFAULT_HOST_ENV_FILE);
  const envValues = readPrivateEnvFile(envFile);
  if (Object.keys(envValues).length === 0) {
    fail(
      `Host env file not found or empty: ${path.relative(ROOT, envFile)}. Run pnpm share:host first.`,
    );
  }
  if (!envValues.API_TOKEN)
    fail(`Host env file is missing API_TOKEN: ${path.relative(ROOT, envFile)}`);
  if (envValues.VITE_API_TOKEN) fail("Refusing to start: host env file contains VITE_API_TOKEN.");
  if ((envValues.API_SERVE_FRONTEND ?? "true") !== "false") assertNoBuildTimeViteApiToken();
  if (splitCsv(envValues.API_ALLOWED_HOSTS).length === 0) {
    console.log(
      "Warning: API_ALLOWED_HOSTS is empty. Non-loopback clients will fail Host validation until you rerun pnpm share:host with --host or --url.",
    );
  }

  const childEnv = { ...process.env, ...envValues };
  delete childEnv.VITE_API_TOKEN;
  for (const name of [
    "JUNBAN_DESKTOP_SIDECAR",
    "JUNBAN_DESKTOP_SIDECAR_PROTOCOL",
    "JUNBAN_DESKTOP_SIDECAR_BUILD_VERSION",
    "JUNBAN_DESKTOP_SIDECAR_OPERATION",
    "JUNBAN_DESKTOP_LEGACY_DB_DIR",
    "JUNBAN_DESKTOP_SERVER_DB_DIR",
    "JUNBAN_DESKTOP_OWNER_LOCK",
  ]) {
    delete childEnv[name];
  }

  if (options.dryRun) {
    console.log(`Would start Junban API with ${path.relative(ROOT, envFile)}.`);
    console.log("Command: node --import tsx src/server.ts");
    return;
  }

  const child = spawn(process.execPath, ["--import", "tsx", "src/server.ts"], {
    cwd: ROOT,
    stdio: "inherit",
    env: childEnv,
    shell: process.platform === "win32",
  });

  child.on("exit", (code, signal) => {
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
  child.on("error", (error) => fail(error.message));
}

function runClient(options) {
  if (options.token)
    fail("Do not put the API token in client env files. Enter it in Settings > Data at runtime.");
  const envFile = resolvePath(options.envFile ?? DEFAULT_CLIENT_ENV_FILE);
  const existing = readPrivateEnvFile(envFile);
  const url = normalizeApiUrl(options.url ?? existing.VITE_API_URL ?? "");
  if (!url) fail("Missing --url <host-url> for client setup.");
  if (existing.VITE_API_TOKEN && !options.removeViteApiToken) {
    fail(
      `${path.relative(ROOT, envFile)} already contains VITE_API_TOKEN. Remove it first, or rerun with --remove-vite-api-token.`,
    );
  }

  updateEnvFile(
    envFile,
    {
      VITE_API_URL: url,
      VITE_USE_BACKEND: "true",
    },
    {
      dryRun: options.dryRun,
      removeKeys: options.removeViteApiToken ? ["VITE_API_TOKEN"] : [],
    },
  );

  console.log(
    `Remote Server client config ${options.dryRun ? "would be written" : "written"}: ${path.relative(ROOT, envFile)}`,
  );
  console.log(`API URL: ${url}`);
  console.log("Next steps:");
  console.log("  1. Start the client frontend with `pnpm dev` or reload the app.");
  console.log("  2. Open Settings > Data > Server Connection.");
  console.log(
    "  3. Confirm the URL managed by VITE_API_URL and shown read-only, then paste the host access token; the token is stored per browser/device in localStorage.",
  );
  console.log(
    "  4. To return to local data, remove VITE_API_URL and VITE_USE_BACKEND from .env.local, restart Vite, and reload Junban.",
  );
  printRemoteServerWarnings();
}

const [mode, ...rawArgs] = process.argv.slice(2);
if (mode === "-h" || mode === "--help") {
  usage();
  process.exit(0);
}
const options = parseOptions(rawArgs);
if (!mode || options.help) {
  usage();
  process.exit(mode ? 0 : 1);
}

try {
  switch (mode) {
    case "host":
      runHost(options);
      break;
    case "start-host":
      runStartHost(options);
      break;
    case "client":
      runClient(options);
      break;
    default:
      fail(`Unknown mode: ${mode}`);
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
