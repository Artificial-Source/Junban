import { spawn } from "node:child_process";

// Repository commands honor the documented root .env file. Node preserves values
// already supplied by the invoking shell, so operator overrides keep precedence.
try {
  process.loadEnvFile(".env");
} catch (error) {
  if (error?.code !== "ENOENT") throw error;
}

const [, , profile, ...commandParts] = process.argv;
const VALID_PROFILES = new Set(["daily", "dev"]);
const ENV_ASSIGNMENT_RE = /^[A-Za-z_][A-Za-z0-9_]*=.*/;

if (!profile || commandParts.length === 0) {
  console.error(
    "Usage: node scripts/run-with-profile.mjs <profile> [KEY=value ...] <command> [...args]",
  );
  process.exit(1);
}

if (!VALID_PROFILES.has(profile)) {
  console.error(
    `Invalid profile \"${profile}\". Expected one of: ${Array.from(VALID_PROFILES).join(", ")}`,
  );
  process.exit(1);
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

const child = spawn(command, args, {
  stdio: "inherit",
  env: {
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
