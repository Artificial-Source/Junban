#!/usr/bin/env node
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

const request = JSON.parse(await readFile(process.argv[2] ?? "", "utf8"));
if (!request.executable || !request.server || !request.env || !Number.isInteger(request.port)) {
  process.exitCode = 64;
  process.stderr.write("Invalid unified desktop runtime controller request\n");
} else {
  const child = spawn(request.executable, [request.server], {
    cwd: request.cwd,
    env: request.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    output += chunk;
    const newline = output.indexOf("\n");
    if (newline < 0) return;
    try {
      const ready = JSON.parse(output.slice(0, newline));
      if (ready.kind !== "ready" || ready.port !== request.port) throw new Error("not ready");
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
}
