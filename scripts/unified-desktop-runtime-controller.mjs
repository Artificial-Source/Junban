#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

const DESKTOP_SERVER_PROTOCOL = 2;
const DESKTOP_SERVER_ADMIT_FRAME = '{"kind":"admit","protocol":2}\n';
const request = JSON.parse(await readFile(process.argv[2] ?? "", "utf8"));
if (
  !request.executable ||
  !request.server ||
  !request.env ||
  !Number.isInteger(request.port) ||
  request.protocol !== DESKTOP_SERVER_PROTOCOL
) {
  process.exitCode = 64;
  process.stderr.write("Invalid unified desktop runtime controller request\n");
} else {
  const child = spawn(request.executable, [request.server], {
    cwd: request.cwd,
    env: request.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  let announced = false;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    output += chunk;
    const newline = output.indexOf("\n");
    if (newline < 0 || announced) return;
    try {
      const ready = JSON.parse(output.slice(0, newline));
      if (
        ready.kind !== "ready" ||
        ready.protocol !== DESKTOP_SERVER_PROTOCOL ||
        ready.port !== request.port
      ) {
        throw new Error("not ready");
      }
      announced = true;
      process.stdout.write(
        `${JSON.stringify({ kind: "ready", pid: child.pid, port: request.port })}\n`,
      );
    } catch {
      process.exitCode = 1;
      process.stderr.write("Sidecar failed controller readiness\n");
      child.kill();
    }
  });
  child.stderr.resume();
  child.once("exit", (code) => process.exit(code ?? 1));
  child.stdin.write(DESKTOP_SERVER_ADMIT_FRAME, (error) => {
    if (!error) return;
    process.exitCode = 1;
    process.stderr.write("Sidecar admission failed\n");
    child.kill();
  });
}
