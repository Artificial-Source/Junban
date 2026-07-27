import { spawnSync } from "node:child_process";
import Database from "better-sqlite3";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createDefaultToolRegistry } from "../../src/ai/tool-registry.js";
import { compareRawToolNames } from "../../src/cli/tool-adapter.js";

const root = path.resolve(".");
const cliEntry = path.join(root, "dist-node", "cli", "index.js");
const temporaryRoots: string[] = [];

function temporaryRoot(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "junban-cli-tool-exec-"));
  temporaryRoots.push(directory);
  return directory;
}

function runCli(
  args: string[],
  rootDirectory: string,
  extraEnv: NodeJS.ProcessEnv = {},
): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [cliEntry, ...args], {
    cwd: rootDirectory,
    encoding: "utf8",
    env: {
      ...process.env,
      DB_PATH: path.join(rootDirectory, "junban.db"),
      PLUGIN_DIR: path.join(rootDirectory, "plugins"),
      XDG_STATE_HOME: path.join(rootDirectory, "state"),
      XDG_DATA_HOME: path.join(rootDirectory, "xdg-data"),
      HOME: path.join(rootDirectory, "home"),
      ...extraEnv,
    },
  });
}

function expectSingleJsonDocument(stdout: string): unknown {
  expect(stdout).not.toBe("");
  const parsed = JSON.parse(stdout);
  // Ensure exactly one JSON document (no trailing second value)
  expect(() => JSON.parse(stdout.trim() + "0")).toThrow();
  return parsed;
}

function installApprovedDebugPlugin(rootDirectory: string): void {
  const pluginId = "debug-fixture";
  const pluginDirectory = path.join(rootDirectory, "plugins", pluginId);
  fs.mkdirSync(pluginDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(pluginDirectory, "manifest.json"),
    JSON.stringify({
      id: pluginId,
      name: "Debug Fixture",
      version: "1.0.0",
      author: "Junban tests",
      description: "Executable stdout-purity fixture",
      main: "index.mjs",
      minJunbanVersion: "0.1.0",
      permissions: ["ai:tools"],
    }),
  );
  fs.writeFileSync(
    path.join(pluginDirectory, "index.mjs"),
    `export default class DebugFixture {
  async onLoad() {
    console.debug("debug-fixture:activation");
    this.app.ai.registerTool(
      {
        name: "echo_debug",
        description: "Echo a value after writing a debug diagnostic",
        parameters: {
          type: "object",
          properties: { value: { type: "string" } },
          required: ["value"],
        },
      },
      async (args) => {
        console.debug("debug-fixture:execution", args.value);
        return JSON.stringify({ success: true, value: args.value });
      },
    );
  }

  async onUnload() {
    console.debug("debug-fixture:unload");
  }
}
`,
  );

  const bootstrap = runCli(["list-projects", "--json"], rootDirectory);
  expect(bootstrap.status, bootstrap.stderr).toBe(0);
  expectSingleJsonDocument(bootstrap.stdout);

  const database = new Database(path.join(rootDirectory, "junban.db"));
  const now = new Date().toISOString();
  const setSetting = database.prepare(
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  setSetting.run("community_plugins_enabled", "true", now);
  setSetting.run(`plugin_permissions:${pluginId}`, JSON.stringify(["ai:tools"]), now);
  database.close();
}

afterAll(() => {
  for (const rootDirectory of temporaryRoots.splice(0)) {
    fs.rmSync(rootDirectory, { recursive: true, force: true });
  }
});

describe("built CLI registry tool surfaces", () => {
  // Each case launches one or more cold CLI processes with migrations.
  it("emits a deterministic catalog with direct aliases", () => {
    const rootDirectory = temporaryRoot();
    const result = runCli(["tools", "--json"], rootDirectory);
    expect(result.status, result.stderr).toBe(0);
    const catalog = expectSingleJsonDocument(result.stdout) as {
      format: string;
      version: number;
      tools: Array<{
        name: string;
        command: string | null;
        commandUnavailableReason: string | null;
        source: string;
        origin: "builtin" | "plugin";
      }>;
    };

    expect(catalog.format).toBe("junban-tool-catalog");
    expect(catalog.version).toBe(1);
    expect(catalog.tools.length).toBeGreaterThan(0);
    expect(catalog.tools.map((tool) => tool.name)).toEqual(
      [...catalog.tools.map((tool) => tool.name)].sort(compareRawToolNames),
    );

    const coreNames = createDefaultToolRegistry({ quiet: true })
      .getDefinitions()
      .map((tool) => tool.name)
      .sort(compareRawToolNames);
    expect(catalog.tools.map((tool) => tool.name)).toEqual(coreNames);

    for (const entry of catalog.tools) {
      expect(entry.source).toBe("builtin");
      expect(entry.origin).toBe("builtin");
      expect(entry.command).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(entry.commandUnavailableReason).toBeNull();
    }

    // Bootstrap/plugin diagnostics must not pollute stdout.
    expect(result.stdout.trim().startsWith("{")).toBe(true);
  }, 60_000);

  it("supports exact tool call fallback and direct create-task alias", () => {
    const rootDirectory = temporaryRoot();

    const viaCall = runCli(
      ["tool", "call", "create_task", "--input-json", JSON.stringify({ title: "exact call" })],
      rootDirectory,
    );
    expect(viaCall.status, viaCall.stderr).toBe(0);
    expect(expectSingleJsonDocument(viaCall.stdout)).toMatchObject({
      success: true,
      task: { title: "exact call" },
    });

    const viaDirect = runCli(
      ["create-task", "--title", "direct alias", "--priority", "2", "--json"],
      rootDirectory,
    );
    expect(viaDirect.status, viaDirect.stderr).toBe(0);
    expect(expectSingleJsonDocument(viaDirect.stdout)).toMatchObject({
      success: true,
      task: { title: "direct alias", priority: 2 },
    });

    const unknown = runCli(["tool", "call", "missing_tool"], rootDirectory);
    expect(unknown.status).toBe(1);
    expect(expectSingleJsonDocument(unknown.stdout)).toMatchObject({
      code: "TOOL_NOT_FOUND",
    });
  }, 60_000);

  it("covers reminders, projects, tags, and planning tools", () => {
    const rootDirectory = temporaryRoot();

    const project = runCli(["create-project", "--name", "Agent Project", "--json"], rootDirectory);
    expect(project.status, project.stderr).toBe(0);
    const projectPayload = expectSingleJsonDocument(project.stdout) as {
      project?: { id: string };
      id?: string;
    };
    const projectId =
      projectPayload.project?.id ??
      (projectPayload as { success?: boolean; project?: { id: string } }).project?.id;
    expect(projectId).toBeTruthy();

    const createdTask = runCli(
      [
        "create-task",
        "--input-json",
        JSON.stringify({ title: "Plan work", projectId, tags: ["focus"] }),
      ],
      rootDirectory,
    );
    expect(createdTask.status, createdTask.stderr).toBe(0);
    const task = expectSingleJsonDocument(createdTask.stdout) as {
      task: { id: string };
    };

    const tags = runCli(["list-tags", "--json"], rootDirectory);
    expect(tags.status, tags.stderr).toBe(0);
    expect(expectSingleJsonDocument(tags.stdout)).toMatchObject({
      tags: expect.arrayContaining([expect.objectContaining({ name: "focus" })]),
    });

    const reminder = runCli(
      [
        "set-reminder",
        "--input-json",
        JSON.stringify({ taskId: task.task.id, remindAt: "2099-01-01T12:00:00.000Z" }),
      ],
      rootDirectory,
    );
    expect(reminder.status, reminder.stderr).toBe(0);
    expectSingleJsonDocument(reminder.stdout);

    const listedReminders = runCli(["list-reminders", "--json"], rootDirectory);
    expect(listedReminders.status, listedReminders.stderr).toBe(0);
    expectSingleJsonDocument(listedReminders.stdout);

    const plan = runCli(["plan-my-day", "--json"], rootDirectory);
    expect(plan.status, plan.stderr).toBe(0);
    expectSingleJsonDocument(plan.stdout);

    const query = runCli(["query-tasks", "--status", "pending", "--json"], rootDirectory);
    expect(query.status, query.stderr).toBe(0);
    expectSingleJsonDocument(query.stdout);
  }, 60_000);

  it("rejects duplicate flags, combined flag/json properties, and invalid booleans", () => {
    const rootDirectory = temporaryRoot();

    const repeated = runCli(["create-task", "--title", "a", "--title", "b"], rootDirectory);
    expect(repeated.status).toBe(1);
    expect(expectSingleJsonDocument(repeated.stdout)).toMatchObject({
      code: "VALIDATION_ERROR",
    });

    const both = runCli(
      ["create-task", "--title", "a", "--input-json", JSON.stringify({ title: "b" })],
      rootDirectory,
    );
    expect(both.status).toBe(1);
    expect(expectSingleJsonDocument(both.stdout)).toMatchObject({
      code: "VALIDATION_ERROR",
    });

    const badBool = runCli(["create-task", "--title", "x", "--is-someday", "yes"], rootDirectory);
    expect(badBool.status).toBe(1);
    expect(expectSingleJsonDocument(badBool.stdout)).toMatchObject({
      code: "VALIDATION_ERROR",
    });
    expect(badBool.stdout).toContain("--is-someday");

    const repeatedInputJson = runCli(
      [
        "create-task",
        "--input-json",
        JSON.stringify({ title: "a" }),
        "--input-json",
        JSON.stringify({ title: "b" }),
      ],
      rootDirectory,
    );
    expect(repeatedInputJson.status).toBe(1);
    expect(expectSingleJsonDocument(repeatedInputJson.stdout)).toMatchObject({
      code: "VALIDATION_ERROR",
      error: expect.stringMatching(/--input-json cannot be repeated/),
    });

    const repeatedInputJsonEquals = runCli(
      [
        "tool",
        "call",
        "create_task",
        `--input-json=${JSON.stringify({ title: "a" })}`,
        `--input-json=${JSON.stringify({ title: "b" })}`,
      ],
      rootDirectory,
    );
    expect(repeatedInputJsonEquals.status).toBe(1);
    expect(expectSingleJsonDocument(repeatedInputJsonEquals.stdout)).toMatchObject({
      code: "VALIDATION_ERROR",
      error: expect.stringMatching(/--input-json cannot be repeated/),
    });

    const repeatedJson = runCli(["tools", "--json", "--json"], rootDirectory);
    expect(repeatedJson.status).toBe(1);
    expect(expectSingleJsonDocument(repeatedJson.stdout)).toMatchObject({
      code: "VALIDATION_ERROR",
      error: expect.stringMatching(/--json cannot be repeated/),
    });
  }, 60_000);

  it("supports dash-leading option values via equals form with kebab flags", () => {
    const rootDirectory = temporaryRoot();
    // Create a task whose id we control through normal create, then update with dashed-looking string fields.
    const created = runCli(["create-task", "--title", "dash"], rootDirectory);
    expect(created.status, created.stderr).toBe(0);
    const taskId = (expectSingleJsonDocument(created.stdout) as { task: { id: string } }).task.id;

    const updated = runCli(
      ["update-task", `--task-id=${taskId}`, "--title", "-leading-title"],
      rootDirectory,
    );
    expect(updated.status, updated.stderr).toBe(0);
    expect(expectSingleJsonDocument(updated.stdout)).toMatchObject({
      task: { title: "-leading-title" },
    });

    const reminder = runCli(
      ["set-reminder", `--task-id=${taskId}`, "--remind-at", "2099-06-01T15:00:00.000Z"],
      rootDirectory,
    );
    expect(reminder.status, reminder.stderr).toBe(0);
    expect(expectSingleJsonDocument(reminder.stdout)).toMatchObject({
      success: true,
      task: { id: taskId, remindAt: "2099-06-01T15:00:00.000Z" },
    });
  }, 60_000);

  it("keeps help/version human and legacy commands free of plugin activation", () => {
    const rootDirectory = temporaryRoot();

    const help = runCli(["--help"], rootDirectory);
    expect(help.status, help.stderr).toBe(0);
    expect(help.stdout).toContain("Usage:");
    expect(() => JSON.parse(help.stdout)).toThrow();

    const createHelp = runCli(["create-task", "--help"], rootDirectory);
    expect(createHelp.status, createHelp.stderr).toBe(0);
    expect(createHelp.stdout).toContain("create-task");
    expect(createHelp.stdout).toContain("--input-json");
    expect(createHelp.stdout).toContain("--is-someday");
    expect(createHelp.stdout).toContain("--due-date");
    expect(createHelp.stdout).toContain("--remind-at");
    expect(createHelp.stdout).not.toContain("--isSomeday");
    expect(createHelp.stdout).not.toContain("--dueDate");
    expect(createHelp.stdout).not.toContain("--remindAt");
    // Help must not open storage.
    expect(fs.existsSync(path.join(rootDirectory, "junban.db"))).toBe(false);

    const version = runCli(["--version"], rootDirectory);
    expect(version.status, version.stderr).toBe(0);
    expect(version.stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);

    const add = runCli(["add", "legacy task", "--json"], rootDirectory);
    expect(add.status, add.stderr).toBe(0);
    expect(expectSingleJsonDocument(add.stdout)).toMatchObject({ title: "legacy task" });

    // recovery must not bootstrap active storage through registry paths
    const recovery = runCli(["recovery", "list", "--json"], rootDirectory);
    expect(recovery.status, recovery.stderr).toBe(0);
    expectSingleJsonDocument(recovery.stdout);
  }, 60_000);

  it("packages only source built-ins that declare exact ai:tools permission", () => {
    const sourceBuiltinRoot = path.join(root, "src", "plugins", "builtin");
    const expectedToolPluginIds = fs
      .readdirSync(sourceBuiltinRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((pluginId) => {
        const manifest = JSON.parse(
          fs.readFileSync(path.join(sourceBuiltinRoot, pluginId, "manifest.json"), "utf8"),
        ) as { permissions?: unknown };
        return Array.isArray(manifest.permissions) && manifest.permissions.includes("ai:tools");
      })
      .sort((left, right) => left.localeCompare(right));

    // Authoritative current set is timeblocking-only; still derive from source manifests.
    expect(expectedToolPluginIds).toEqual(["timeblocking"]);

    const builtinRoot = path.join(root, "dist-node", "plugins", "builtin");
    expect(fs.existsSync(builtinRoot)).toBe(true);
    const packagedPluginIds = fs
      .readdirSync(builtinRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
    expect(packagedPluginIds).toEqual(expectedToolPluginIds);

    for (const pluginId of expectedToolPluginIds) {
      const pluginDir = path.join(builtinRoot, pluginId);
      expect(fs.existsSync(path.join(pluginDir, "index.mjs"))).toBe(true);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(pluginDir, "manifest.json"), "utf8"),
      ) as { main: string; permissions: string[] };
      expect(manifest.main).toBe("index.mjs");
      expect(manifest.permissions).toContain("ai:tools");
    }

    // Ensure package files list includes dist-node (tarball contents).
    const packageJson = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      files: string[];
    };
    expect(packageJson.files).toContain("dist-node");
  }, 60_000);

  it("loads packaged built-in plugins on tools/catalog and contains plugin console noise", () => {
    const rootDirectory = temporaryRoot();
    // Empty community plugin dir; built-ins still load from dist-node/plugins/builtin.
    fs.mkdirSync(path.join(rootDirectory, "plugins"), { recursive: true });

    const catalog = runCli(["tools"], rootDirectory);
    expect(catalog.status, catalog.stderr).toBe(0);
    const payload = expectSingleJsonDocument(catalog.stdout) as {
      tools: Array<{
        name: string;
        source: string;
        origin: "builtin" | "plugin";
        command: string | null;
        commandUnavailableReason: string | null;
      }>;
    };

    // Core tools remain even if some plugins fail; activated plugin tools may also appear.
    const coreToolCount = createDefaultToolRegistry({ quiet: true }).getDefinitions().length;
    expect(coreToolCount).toBeGreaterThan(0);
    expect(payload.tools.length).toBeGreaterThanOrEqual(coreToolCount);
    const pluginTools = payload.tools.filter((tool) => tool.origin === "plugin");
    for (const tool of pluginTools) {
      expect(tool.command).toBeNull();
      expect(tool.commandUnavailableReason).toBe("dynamic-plugin-tool");
    }

    // stdout must be exactly one JSON document (plugin console redirected).
    expect(catalog.stdout.trim().startsWith("{")).toBe(true);
    expect(catalog.stdout).not.toMatch(/\n\{/);
  }, 60_000);

  it("activates packaged tool-contributing built-ins and executes a safe read tool", () => {
    const rootDirectory = temporaryRoot();
    fs.mkdirSync(path.join(rootDirectory, "plugins"), { recursive: true });
    const dbPath = path.join(rootDirectory, "junban.db");

    // Create/migrate the disposable absolute DB via the packaged CLI first.
    const bootstrap = runCli(["list-projects", "--json"], rootDirectory);
    expect(bootstrap.status, bootstrap.stderr).toBe(0);
    expect(fs.existsSync(dbPath)).toBe(true);

    const sourceBuiltinRoot = path.join(root, "src", "plugins", "builtin");
    const expectedToolPluginIds = fs
      .readdirSync(sourceBuiltinRoot, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .filter((pluginId) => {
        const manifest = JSON.parse(
          fs.readFileSync(path.join(sourceBuiltinRoot, pluginId, "manifest.json"), "utf8"),
        ) as { permissions?: unknown };
        return Array.isArray(manifest.permissions) && manifest.permissions.includes("ai:tools");
      })
      .sort((left, right) => left.localeCompare(right));
    expect(expectedToolPluginIds.length).toBeGreaterThanOrEqual(1);
    const pluginId = expectedToolPluginIds[0];

    const packagedManifest = JSON.parse(
      fs.readFileSync(
        path.join(root, "dist-node", "plugins", "builtin", pluginId, "manifest.json"),
        "utf8",
      ),
    ) as { id: string; permissions: string[]; main: string };
    expect(packagedManifest.id).toBe(pluginId);
    expect(packagedManifest.main).toBe("index.mjs");
    expect(
      fs.existsSync(path.join(root, "dist-node", "plugins", "builtin", pluginId, "index.mjs")),
    ).toBe(true);

    // Seed the existing app_settings permission record for the packaged built-in.
    const database = new Database(dbPath);
    const now = new Date().toISOString();
    database
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(
        `plugin_permissions:${packagedManifest.id}`,
        JSON.stringify(packagedManifest.permissions),
        now,
      );
    database.close();

    const catalog = runCli(["tools"], rootDirectory);
    expect(catalog.status, catalog.stderr).toBe(0);
    const payload = expectSingleJsonDocument(catalog.stdout) as {
      tools: Array<{
        name: string;
        source: string;
        origin: "builtin" | "plugin";
        command: string | null;
        commandUnavailableReason: string | null;
      }>;
    };

    const pluginTools = payload.tools.filter(
      (tool) => tool.origin === "plugin" && tool.source === pluginId,
    );
    expect(pluginTools.length).toBeGreaterThanOrEqual(1);
    for (const tool of pluginTools) {
      expect(tool.command).toBeNull();
      expect(tool.commandUnavailableReason).toBe("dynamic-plugin-tool");
    }

    const listBlocksTool =
      pluginTools.find((tool) => tool.name.endsWith("timeblocking_list_blocks")) ??
      pluginTools.find((tool) => tool.name.includes("list_blocks")) ??
      pluginTools[0];
    expect(listBlocksTool, JSON.stringify(pluginTools.map((tool) => tool.name))).toBeDefined();

    const listed = runCli(
      ["tool", "call", listBlocksTool!.name, "--input-json", "{}"],
      rootDirectory,
    );
    expect(listed.status, listed.stderr).toBe(0);
    expectSingleJsonDocument(listed.stdout);
  }, 90_000);

  it("keeps stdout parseable when an approved plugin uses console.debug", () => {
    const rootDirectory = temporaryRoot();
    installApprovedDebugPlugin(rootDirectory);

    const called = runCli(
      [
        "tool",
        "call",
        "debug-fixture__echo_debug",
        "--input-json",
        JSON.stringify({ value: "proof" }),
      ],
      rootDirectory,
    );

    expect(called.status, called.stderr).toBe(0);
    expect(expectSingleJsonDocument(called.stdout)).toEqual({ success: true, value: "proof" });
    expect(called.stderr).toContain("debug-fixture:activation");
    expect(called.stderr).toContain("debug-fixture:execution proof");
    expect(called.stderr).toContain("debug-fixture:unload");
    expect(called.stdout).not.toContain("debug-fixture");
  }, 60_000);

  it("does not touch packaged AppData paths", () => {
    const rootDirectory = temporaryRoot();
    const fakeAppData = path.join(rootDirectory, "appdata-sentinel");
    fs.mkdirSync(fakeAppData, { recursive: true });
    const before = fs.readdirSync(fakeAppData);

    runCli(["tools"], rootDirectory, {
      APPDATA: fakeAppData,
      HOME: path.join(rootDirectory, "home"),
      XDG_DATA_HOME: path.join(rootDirectory, "xdg-data"),
    });

    expect(fs.readdirSync(fakeAppData)).toEqual(before);
  }, 60_000);
});
