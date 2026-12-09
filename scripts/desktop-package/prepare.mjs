// Native-target package inputs: rebuild the renderer and stage the matching host.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const options = { cwd: root, stdio: "inherit" };
const pnpm = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
// A package must not inherit stale assets even if Vite's output-cleaning defaults change.
rmSync(path.join(root, "dist"), { recursive: true, force: true });
for (const script of ["build", "check:release-graph"]) {
  execFileSync(pnpm, [script], { ...options, shell: process.platform === "win32" });
}
execFileSync(
  process.platform === "win32" ? "python" : "python3",
  ["-B", "scripts/desktop-package/voice_guard.py", "dist", "--tauri"],
  options,
);
const host = /^host: (.+)$/m.exec(execFileSync("rustc", ["-vV"], { encoding: "utf8" }))[1].trim();
const target = process.env.TAURI_ENV_TARGET_TRIPLE || host;
if (target !== host) throw new Error("Build desktop packages on the target architecture.");
const profile = process.env.TAURI_ENV_DEBUG === "true" ? "debug" : "release";
const { target_directory: out } = JSON.parse(
  execFileSync("cargo", ["metadata", "--locked", "--no-deps", "--format-version", "1"], {
    cwd: root,
    encoding: "utf8",
  }),
);
execFileSync(
  "cargo",
  [
    "build",
    "--locked",
    "-p",
    "junban-plugin-host",
    ...(profile === "release" ? ["--release"] : []),
  ],
  options,
);
const bin = path.join(root, "src-tauri", "binaries");
mkdirSync(bin, { recursive: true });
const ext = process.platform === "win32" ? ".exe" : "";
copyFileSync(
  path.join(out, profile, `junban-plugin-host${ext}`),
  path.join(bin, `junban-plugin-host-${target}${ext}`),
);
