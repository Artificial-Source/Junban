import { afterEach, describe, expect, it, vi } from "vitest";
import type { LLMExecutionContext, PipelineResult } from "../../../src/ai/core/context.js";
import { DEFAULT_CAPABILITIES } from "../../../src/ai/core/capabilities.js";
import type { LLMExecutor } from "../../../src/ai/provider/interface.js";
import type { StreamEvent } from "../../../src/ai/types.js";

const nativeLifecycle = vi.hoisted(() => ({
  shutdownHandler: null as ((event: { payload: { action: "quit" | "restart" } }) => void) | null,
  listen: vi.fn(
    async (
      _event: string,
      handler: (event: { payload: { action: "quit" | "restart" } }) => void,
    ) => {
      nativeLifecycle.shutdownHandler = handler;
      return () => {
        nativeLifecycle.shutdownHandler = null;
      };
    },
  ),
  invoke: vi.fn(async () => undefined),
}));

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

vi.mock("@tauri-apps/api/event", () => ({ listen: nativeLifecycle.listen }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: nativeLifecycle.invoke }));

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

// Vite turns this import into the packaged asset URL. Vitest runs in Node, so
// substitute only that URL and exercise the production createWebDb factory.
vi.mock("sql.js/dist/sql-wasm.wasm?url", () => ({
  default: `${process.cwd()}/node_modules/sql.js/dist/sql-wasm.wasm`,
}));

import * as clientWeb from "../../../src/db/client-web.js";
import { getAppSetting, setAppSetting } from "../../../src/ui/api/settings.js";
import { createTask, listTasks } from "../../../src/ui/api/tasks.js";
import {
  approvePluginPermissions,
  getPluginSettings,
  listPlugins,
  updatePluginSetting,
} from "../../../src/ui/api/plugins.js";
import { listChatSessions } from "../../../src/ui/api/ai.js";
import {
  disposeServices,
  getServices,
  requestApplicationShutdown,
} from "../../../src/ui/api/direct-services.js";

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
    nativeLifecycle.invoke.mockReset();
    nativeLifecycle.invoke.mockResolvedValue(undefined);
    nativeLifecycle.shutdownHandler = null;
    vi.unstubAllGlobals();
  });

  it("reloads active plugins and resumes writes when native completion fails", async () => {
    const services = await getServices();
    const pomodoro = (await listPlugins()).find((plugin) => plugin.id === "pomodoro");
    expect(pomodoro).toBeDefined();
    await approvePluginPermissions("pomodoro", pomodoro!.permissions);

    nativeLifecycle.invoke.mockImplementation(async (command: string) => {
      if (command === "complete_shutdown") throw new Error("native completion failed");
    });

    await expect(requestApplicationShutdown("quit")).rejects.toThrow("native completion failed");
    expect(nativeLifecycle.invoke).toHaveBeenCalledWith("cancel_shutdown");
    expect((await listPlugins()).find((plugin) => plugin.id === "pomodoro")?.enabled).toBe(true);

    const task = await createTask({
      title: "Accepted after canceled native shutdown",
      priority: 1,
      dueTime: false,
    });
    await services.flush();
    expect((await listTasks()).some((candidate) => candidate.id === task.id)).toBe(true);
  });

  it("restores representative state after acknowledged quit and runtime recreation", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("HTTP must not be used")));
    const createWebDbSpy = vi.spyOn(clientWeb, "createWebDb");
    vi.stubGlobal("fetch", fetchSpy);

    const first = await getServices();
    expect(createWebDbSpy).toHaveBeenCalledTimes(1);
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

    // The native process may exit only after the renderer acknowledges a durable flush.
    await requestApplicationShutdown("quit");
    expect(nativeLifecycle.invoke).toHaveBeenCalledWith("complete_shutdown", { action: "quit" });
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
  }, 10_000);
});
