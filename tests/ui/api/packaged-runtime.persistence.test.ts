import { afterEach, describe, expect, it, vi } from "vitest";
import type { LLMExecutionContext, PipelineResult } from "../../../src/ai/core/context.js";
import { DEFAULT_CAPABILITIES } from "../../../src/ai/core/capabilities.js";
import type { LLMExecutor } from "../../../src/ai/provider/interface.js";
import type { StreamEvent } from "../../../src/ai/types.js";

const tauriAppData = vi.hoisted(() => {
  const files = new Map<string, Uint8Array>();
  return {
    files,
    exists: vi.fn(async (path: string) => files.has(path)),
    readFile: vi.fn(async (path: string) => {
      const contents = files.get(path);
      if (!contents) throw new Error(`Missing mocked AppData file: ${path}`);
      return contents.slice();
    }),
    writeFile: vi.fn(async (path: string, contents: Uint8Array) => {
      files.set(path, contents.slice());
    }),
    mkdir: vi.fn(async () => undefined),
    remove: vi.fn(async (path: string) => {
      files.delete(path);
    }),
    rename: vi.fn(async (source: string, destination: string) => {
      const contents = files.get(source);
      if (!contents) throw new Error(`Missing mocked AppData source: ${source}`);
      files.set(destination, contents);
      files.delete(source);
    }),
  };
});

vi.mock("@tauri-apps/plugin-fs", () => ({
  BaseDirectory: { AppData: "appData" },
  exists: tauriAppData.exists,
  readFile: tauriAppData.readFile,
  writeFile: tauriAppData.writeFile,
  mkdir: tauriAppData.mkdir,
  remove: tauriAppData.remove,
  rename: tauriAppData.rename,
}));

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => true,
}));

// Vite turns the sql.js WASM import into a packaged asset URL. In Vitest's Node
// process, point the same sql.js runtime at the installed WASM file instead.
vi.mock("../../../src/db/client-web.js", async () => {
  const [{ default: initSqlJs }, { drizzle }, schema, { assertSqliteHealth }, path] =
    await Promise.all([
      import("sql.js"),
      import("drizzle-orm/sql-js"),
      import("../../../src/db/schema.js"),
      import("../../../src/db/sqlite-health.js"),
      import("node:path"),
    ]);
  const sqlRuntime = initSqlJs({
    locateFile: (file) => path.join(process.cwd(), "node_modules/sql.js/dist", file),
  });

  return {
    createWebDb: async (existingData?: Uint8Array) => {
      const SQL = await sqlRuntime;
      const sqlite = existingData ? new SQL.Database(existingData) : new SQL.Database();
      sqlite.run("PRAGMA journal_mode = WAL");
      sqlite.run("PRAGMA foreign_keys = ON");
      assertSqliteHealth(sqlite);
      return { db: drizzle(sqlite, { schema }), sqlite };
    },
  };
});

import { getAppSetting, setAppSetting } from "../../../src/ui/api/settings.js";
import { createTask, listTasks } from "../../../src/ui/api/tasks.js";
import {
  approvePluginPermissions,
  getPluginSettings,
  listPlugins,
  updatePluginSetting,
} from "../../../src/ui/api/plugins.js";
import { listChatSessions } from "../../../src/ui/api/ai.js";
import { disposeServices, getServices } from "../../../src/ui/api/direct-services.js";

function createExecutor(response: string): LLMExecutor {
  return {
    getCapabilities: () => ({ ...DEFAULT_CAPABILITIES }),
    execute: async (_context: LLMExecutionContext): Promise<PipelineResult> => ({
      mode: "stream",
      events: (async function* (): AsyncGenerator<StreamEvent> {
        if (response) yield { type: "token", data: response };
        yield { type: "done", data: "" };
      })(),
    }),
  };
}

describe("packaged Tauri direct-service persistence", () => {
  afterEach(async () => {
    await disposeServices();
    tauriAppData.files.clear();
    window.localStorage.clear();
    vi.unstubAllGlobals();
  });

  it("restores representative state after an explicit flush and runtime recreation", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("HTTP must not be used")));
    vi.stubGlobal("fetch", fetchSpy);

    const first = await getServices();
    expect(first.storage.constructor.name).toBe("SQLiteBackend");

    const task = await createTask({
      title: "Packaged runtime characterization",
      priority: 2,
      dueTime: false,
    });
    await setAppSetting("font_size", "18");

    const timeblocking = (await listPlugins()).find((plugin) => plugin.id === "timeblocking");
    expect(timeblocking).toBeDefined();
    await approvePluginPermissions("timeblocking", timeblocking!.permissions);
    await updatePluginSetting("timeblocking", "defaultDurationMinutes", "60");

    const firstAI = await first.getAIRuntime();
    const toolServices = {
      taskService: first.taskService,
      projectService: first.projectService,
      tagService: first.tagService,
      statsService: first.statsService,
      storage: first.storage,
    };
    const block = JSON.parse(
      await firstAI.toolRegistry.execute(
        "timeblocking__timeblocking_create_block",
        {
          title: "Persisted focus block",
          date: "2026-07-15",
          startTime: "09:00",
          endTime: "10:00",
          taskId: task.id,
        },
        toolServices,
      ),
    ) as { id: string; title: string; taskId?: string };

    const session = firstAI.chatManager.getOrCreateSession(
      createExecutor("Persisted assistant reply"),
      toolServices,
      {
        queries: first.storage,
        toolRegistry: firstAI.toolRegistry,
        providerName: "characterization",
      },
    );
    session.addUserMessage("Persist this conversation");
    for await (const _event of session.run()) {
      // Drain the deterministic executor so both user and assistant messages are stored.
    }
    const sessionId = session.sessionId;

    // Explicit lifecycle boundary: cancel queued autosaves and await the Tauri AppData write.
    await first.flush();
    const persisted = tauriAppData.files.get("ASF Junban/junban.db");
    expect(persisted?.byteLength).toBeGreaterThan(0);
    expect(tauriAppData.writeFile).toHaveBeenCalledWith(
      "ASF Junban/junban.db.tmp",
      expect.any(Uint8Array),
      { baseDir: "appData" },
    );

    await disposeServices();
    const restored = await getServices();

    expect(await listTasks()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: task.id, title: "Packaged runtime characterization" }),
      ]),
    );
    expect(await getAppSetting("font_size")).toBe("18");
    expect(await getPluginSettings("timeblocking")).toMatchObject({
      defaultDurationMinutes: "60",
    });
    expect((await listPlugins()).find((plugin) => plugin.id === "timeblocking")?.enabled).toBe(
      true,
    );

    const restoredAI = await restored.getAIRuntime();
    const restoredToolServices = {
      taskService: restored.taskService,
      projectService: restored.projectService,
      tagService: restored.tagService,
      statsService: restored.statsService,
      storage: restored.storage,
    };
    const blocks = JSON.parse(
      await restoredAI.toolRegistry.execute(
        "timeblocking__timeblocking_list_blocks",
        { date: "2026-07-15" },
        restoredToolServices,
      ),
    ) as Array<{ id: string; title: string; taskId: string | null }>;
    expect(blocks).toEqual([
      expect.objectContaining({ id: block.id, title: "Persisted focus block", taskId: task.id }),
    ]);

    expect(await listChatSessions()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId, title: "Persist this conversation", messageCount: 2 }),
      ]),
    );
    const restoredSession = restoredAI.chatManager.restoreSession(
      createExecutor(""),
      restoredToolServices,
      restored.storage,
      {
        toolRegistry: restoredAI.toolRegistry,
        providerName: "characterization",
      },
    );
    expect(restoredSession?.sessionId).toBe(sessionId);
    expect(restoredSession?.getMessages()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "user", content: "Persist this conversation" }),
        expect.objectContaining({ role: "assistant", content: "Persisted assistant reply" }),
      ]),
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
