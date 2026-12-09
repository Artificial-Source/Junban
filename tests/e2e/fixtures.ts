import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants, createReadStream } from "node:fs";
import { access, copyFile, cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Page } from "@playwright/test";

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
const TOKEN = "test-only-browser-fixture-token-not-for-production-no-real-secrets";
const STARTUP_TIMEOUT_MS = 5_000;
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
 *
 * Unless `newProfile` is set, the profile is one made before new profiles started
 * on the Standard preset: every optional view, keyboard chord, filter and nudge is
 * on. Most scenarios exercise those features rather than first-run defaults.
 */
export async function startServer(
  options: {
    artifact?: "production" | "qa";
    seed?: boolean;
    heavyPersona?: string;
    newProfile?: boolean;
  } = {},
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

  let port = 0;
  let child: ChildProcess | undefined;

  const launch = async () => {
    const launched = spawn(
      binaryPath,
      ["--bind", `${HOST}:${port}`, "--data-dir", dataDir, "--web-dir", webDir],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: { ...process.env, RUST_LOG: "warn" },
      },
    );
    child = launched;

    let stderr = "";
    launched.stderr?.on("data", (data: Buffer) => {
      stderr += data.toString();
    });
    await once(launched, "spawn");

    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (launched.exitCode !== null || launched.signalCode !== null) break;
      try {
        const metadata = JSON.parse(await readFile(join(dataDir, "runtime.json"), "utf8")) as {
          address: string;
          pid: number;
          instance_id: string;
        };
        const address = new URL(`http://${metadata.address}`);
        if (metadata.pid === launched.pid && address.hostname === HOST && metadata.instance_id) {
          const response = await fetch(`${address.origin}/api/v1/health`, {
            redirect: "error",
            signal: AbortSignal.timeout(500),
          });
          if (response.ok) {
            const health = (await response.json()) as { status: string; instance_id: string };
            if (health.status === "ok" && health.instance_id === metadata.instance_id) {
              // Existing pages must retain the same origin across a fixture restart.
              port = Number(address.port);
              return address.origin;
            }
          }
        }
      } catch {
        // Metadata and a responding listener are not necessarily ready together.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    await stopServer(launched);
    throw new Error(`Server failed to start. stderr: ${stderr}`);
  };

  let baseUrl: string;

  try {
    if (options.heavyPersona) {
      // Read only the published workload, never an owner's credentials, lock, or WAL.
      const root = options.heavyPersona;
      const manifest = JSON.parse(await readFile(join(root, "manifest.json"), "utf8"));
      if (manifest.persona !== "heavy") throw new Error("Expected a generated heavy persona");
      const db = "junban.sqlite3";
      await copyFile(join(root, "profile", db), join(dataDir, db));
      const hash = createHash("sha256");
      for await (const bytes of createReadStream(join(dataDir, db))) hash.update(bytes);
      if (hash.digest("hex") !== manifest.files[db]) throw new Error("Persona database changed");
      await cp(join(root, "profile", "plugins"), join(dataDir, "plugins"), { recursive: true });
    }
    await writeFile(join(dataDir, "access-token"), `${TOKEN}\n`, { mode: 0o600 });
    baseUrl = await launch();
    if (!options.heavyPersona && !options.newProfile) {
      // Rewrite the closed profile so its catalog revision stays where a new one starts.
      await stopServer(child);
      enableEverything(join(dataDir, "junban.sqlite3"));
      await launch();
    }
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
        // Backdating a completion must not place it before the task was created.
        "connection.executemany('UPDATE tasks SET created_at = CASE WHEN julianday(created_at) < julianday(:completedAt) THEN created_at ELSE :completedAt END, completed_at = :completedAt, updated_at = :completedAt WHERE id = :taskId', updates)",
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

function enableEverything(database: string): void {
  const script = [
    "import json, sqlite3, sys",
    "connection = sqlite3.connect(sys.argv[1])",
    "select = \"SELECT value_json FROM app_settings WHERE key = 'settings_json'\"",
    "settings = json.loads(connection.execute(select).fetchone()[0])",
    "settings['visible_views'] = ['calendar', 'completed', 'stats', 'someday', 'cancelled', 'matrix', 'dopamine-menu']",
    "settings['workflow'].update(chords_enabled=True, filters_enabled=True)",
    "for rule in settings['planning']['nudge_rules']: rule['enabled'] = True",
    "connection.execute(\"UPDATE app_settings SET value_json = ? WHERE key = 'settings_json'\", (json.dumps(settings),))",
    "connection.commit()",
    "connection.close()",
  ].join("\n");
  const result = spawnSync("python3", ["-c", script, database], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`Failed to enable every feature: ${result.stderr}`);
}

/** Seed tasks matching the visual baseline README via the real API. */
async function seedTasks(baseUrl: string, token: string): Promise<void> {
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    Origin: baseUrl,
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

/**
 * A real server makes its first automatic backup a minute after it starts, so
 * screenshots pin what Settings → Data reports instead of racing that backup.
 */
export async function pinAutomaticBackups(page: Page, day: string): Promise<void> {
  await page.route("**/api/v1/backup/automatic", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({
          json: {
            enabled: true,
            backups: [
              { date: day, created_at: `${day}T02:00:00Z`, size_bytes: 65_536, restorable: true },
            ],
            last_failure_at: null,
          },
        })
      : route.fallback(),
  );
}
