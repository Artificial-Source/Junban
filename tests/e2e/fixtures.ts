import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { constants } from "node:fs";
import { access, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

export interface ServerContext {
  baseUrl: string;
  token: string;
  dataDir: string;
  restart: () => Promise<void>;
  rewriteCompletionTimes: (
    updates: Array<{ taskId: string; completedAt: string }>,
  ) => Promise<void>;
  cleanup: () => Promise<void>;
}

const HOST = "127.0.0.1";
const PORT = 4299;
const TOKEN = "test-deterministic-token-for-phase-1-visual-baseline-verification";
const SHUTDOWN_TIMEOUT_MS = 5_000;

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);

  return new Promise((resolve) => {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const onExit = () => finish(true);
    const finish = (exited: boolean) => {
      if (timeout) clearTimeout(timeout);
      child.off("exit", onExit);
      resolve(exited);
    };
    child.once("exit", onExit);
    timeout = setTimeout(() => finish(false), timeoutMs);
  });
}

async function stopServer(child: ChildProcess | undefined): Promise<void> {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;

  child.kill("SIGINT");
  if (await waitForExit(child, SHUTDOWN_TIMEOUT_MS)) return;

  child.kill("SIGKILL");
  if (!(await waitForExit(child, SHUTDOWN_TIMEOUT_MS))) {
    throw new Error(`Server process ${child.pid ?? "unknown"} did not exit after SIGKILL`);
  }
}

/**
 * Start the optimized Rust server with a private temp profile and deterministic token.
 * Seeds the five documented tasks via the real API before returning.
 */
export async function startServer(
  options: { artifact?: "production" | "qa"; seed?: boolean } = {},
): Promise<ServerContext> {
  const qa = options.artifact === "qa";
  const artifactDir = qa ? "target/qa-web" : "dist";
  const buildCommand = qa ? "pnpm build:qa" : "pnpm build";
  const webDir = join(process.cwd(), artifactDir);
  const index = await stat(join(webDir, "index.html")).catch(() => null);
  if (!index?.isFile()) {
    throw new Error(`${artifactDir}/index.html not found — run ${buildCommand} first`);
  }

  const bin = process.platform === "win32" ? "junban-server.exe" : "junban-server";
  const binaryPath = join(process.cwd(), "target", "release", bin);
  const binary = await stat(binaryPath).catch(() => null);
  if (!binary?.isFile()) {
    throw new Error("junban-server release binary not found — run `cargo build --release` first");
  }
  await access(binaryPath, constants.X_OK);

  const dataDir = await mkdtemp(join(tmpdir(), "junban-e2e-"));

  const baseUrl = `http://${HOST}:${PORT}`;
  let child: ChildProcess | undefined;

  const launch = async () => {
    child = spawn(
      binaryPath,
      ["--bind", `${HOST}:${PORT}`, "--data-dir", dataDir, "--web-dir", webDir],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, RUST_LOG: "warn" },
      },
    );
    await once(child, "spawn");

    let stderr = "";
    child.stderr?.on("data", (data: Buffer) => {
      stderr += data.toString();
    });

    for (let attempt = 0; attempt < 50; attempt += 1) {
      try {
        const response = await fetch(`${baseUrl}/api/v1/health`);
        if (response.ok) return;
      } catch {
        // The process has not bound its listener yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    await stopServer(child);
    throw new Error(`Server failed to start. stderr: ${stderr}`);
  };

  try {
    await writeFile(join(dataDir, "access-token"), `${TOKEN}\n`, { mode: 0o600 });
    await launch();
    if (options.seed !== false) {
      await seedTasks(baseUrl, TOKEN);
    }
  } catch (error) {
    await stopServer(child);
    await rm(dataDir, { recursive: true, force: true });
    throw error;
  }

  return {
    baseUrl,
    token: TOKEN,
    dataDir,
    restart: async () => {
      await stopServer(child);
      await launch();
    },
    rewriteCompletionTimes: async (updates) => {
      await stopServer(child);
      const script = [
        "import json, sqlite3, sys",
        "connection = sqlite3.connect(sys.argv[1])",
        "updates = json.loads(sys.argv[2])",
        "connection.executemany('UPDATE tasks SET completed_at = ?, updated_at = ? WHERE id = ?', [(item['completedAt'], item['completedAt'], item['taskId']) for item in updates])",
        "connection.commit()",
        "connection.close()",
      ].join("\n");
      const result = spawnSync(
        "python3",
        ["-c", script, join(dataDir, "junban.sqlite3"), JSON.stringify(updates)],
        { encoding: "utf8" },
      );
      if (result.status !== 0) {
        await launch();
        throw new Error(`Failed to rewrite E2E completion times: ${result.stderr}`);
      }
      await launch();
    },
    cleanup: async () => {
      await stopServer(child);
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

/** Seed tasks matching the visual baseline README via the real API. */
async function seedTasks(baseUrl: string, token: string): Promise<void> {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Origin: `http://${HOST}:${PORT}`,
  };

  const tasks = [
    { title: "Review accessibility audit findings", due_date: "2026-07-23" },
    { title: "Write release notes", due_date: "2026-07-23" },
    { title: "Update onboarding copy", due_date: "2026-07-22" },
    { title: "Buy milk", due_date: null },
    { title: "Completed setup checklist", due_date: null },
  ];

  for (const task of tasks) {
    const response = await fetch(`${baseUrl}/api/v1/tasks`, {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": randomUUID() },
      body: JSON.stringify(task),
    });
    if (!response.ok) {
      throw new Error(
        `Failed to seed task "${task.title}": ${response.status} ${await response.text()}`,
      );
    }
  }

  const listResponse = await fetch(`${baseUrl}/api/v1/tasks`, { headers });
  const list = (await listResponse.json()) as { tasks: Array<{ id: string; title: string }> };
  const checklistTask = list.tasks.find((task) => task.title === "Completed setup checklist");
  if (checklistTask) {
    await fetch(`${baseUrl}/api/v1/tasks/${checklistTask.id}/complete`, {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": randomUUID() },
    });
  }
}

/** Navigate to the app with the token in the URL fragment. */
export function appUrlWithToken(baseUrl: string, token: string, path: string = "/"): string {
  return `${baseUrl}${path}#access_token=${token}`;
}
