import path from "node:path";
import { spawn } from "node:child_process";

const [, , profile, ...commandParts] = process.argv;
const VALID_PROFILES = new Set(["daily", "dev"]);
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=.*/;

if (!profile || commandParts.length === 0) {
  console.error(
    "Usage: node scripts/run-with-profile.mjs <profile> [--vite-env <mode>] [KEY=value ...] <command> [...args]",
  );
  process.exit(1);
}

if (!VALID_PROFILES.has(profile)) {
  console.error(
    `Invalid profile \"${profile}\". Expected one of: ${Array.from(VALID_PROFILES).join(", ")}`,
  );
  process.exit(1);
}

let viteEnvMode;
if (commandParts[0] === "--vite-env") {
  commandParts.shift();
  viteEnvMode = commandParts.shift();
  if (!viteEnvMode || viteEnvMode === "local") {
    console.error("--vite-env requires a Vite mode other than local");
    process.exit(1);
  }
}

const envOverrides = {};
while (commandParts[0] && ENV_ASSIGNMENT_RE.test(commandParts[0])) {
  const assignment = commandParts.shift();
  const separatorIndex = assignment.indexOf("=");
  envOverrides[assignment.slice(0, separatorIndex)] = assignment.slice(separatorIndex + 1);
}

const [command, ...args] = commandParts;
if (!command) {
  console.error("Missing command after environment assignments");
  process.exit(1);
}

function isViteEnvironmentOwner(childCommand, childArgs) {
  const executable = path.basename(childCommand).toLowerCase();
  if (executable === "vite" || executable === "vite.cmd" || executable === "vite.exe") return true;

  // `tauri dev` launches package.json's beforeDevCommand, which ultimately starts
  // Vite. Do not contaminate that descendant with root .env values either; its
  // backend child resolves the coordinated development env independently.
  const isTauri =
    executable === "tauri" || executable === "tauri.cmd" || executable === "tauri.exe";
  return isTauri && childArgs[0] === "dev";
}

// Repository Node/backend commands honor the documented root .env file. Values
// already supplied by the invoking shell remain authoritative. Vite must load
// its own env stack so .env.local and mode-specific files retain Vite precedence.
let fileEnv = {};
if (viteEnvMode) {
  const { loadEnv } = await import("vite");
  fileEnv = loadEnv(viteEnvMode, process.cwd(), "");
} else if (!isViteEnvironmentOwner(command, args)) {
  try {
    process.loadEnvFile(".env");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

const child = spawn(command, args, {
  stdio: "inherit",
  env: {
    ...fileEnv,
    ...process.env,
    ...envOverrides,
    JUNBAN_PROFILE: profile,
  },
  shell: process.platform === "win32",
});

child.on("exit", (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});

child.on("error", (error) => {
  console.error(error);
  process.exit(1);
});
