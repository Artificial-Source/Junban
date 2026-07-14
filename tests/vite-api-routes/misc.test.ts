import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerMiscRoutes } from "../../vite-api-routes/misc.js";
import { registerTaskRoutes } from "../../vite-api-routes/tasks.js";
import { clearDiagnosticsForTests, recordDiagnostic } from "../../src/utils/diagnostics.js";
import { createTestServices } from "../integration/helpers.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

function createResetServices() {
  return {
    taskService: { list: vi.fn().mockResolvedValue([]), deleteMany: vi.fn() },
    projectService: { list: vi.fn().mockResolvedValue([]), delete: vi.fn() },
    tagService: { list: vi.fn().mockResolvedValue([]), delete: vi.fn() },
    pluginLoader: {
      unloadAll: vi.fn().mockResolvedValue(undefined),
      discoverBuiltin: vi.fn().mockResolvedValue([]),
      discover: vi.fn().mockResolvedValue([]),
      getAll: vi.fn().mockReturnValue([{ manifest: { id: "stats" } }]),
    },
    settingsManager: { reset: vi.fn() },
    storage: {
      listAllAppSettings: vi.fn().mockReturnValue([
        { key: "saved_filters", value: "[]", updatedAt: "now" },
        {
          key: "plugin_permissions:stats",
          value: '["ui:view"]',
          updatedAt: "now",
        },
      ]),
      deleteAppSetting: vi.fn(),
    },
  };
}

function createHarness(services: unknown) {
  const handlers: Handler[] = [];
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
  } as never;

  registerMiscRoutes(server, async () => services);
  registerTaskRoutes(server, async () => services as never);

  return async function request(
    method: string,
    url: string,
    body?: unknown,
    remoteAddress = "127.0.0.1",
  ) {
    const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
    const req = Readable.from(chunks) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost", "content-type": "application/json" };
    req.socket = { remoteAddress };

    let ended = false;
    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      end(chunk?: string) {
        ended = true;
        if (chunk) text += chunk;
      },
    } as Record<string, unknown>;

    async function dispatch(index: number): Promise<void> {
      if (ended || index >= handlers.length) return;
      let nextPromise: Promise<void> | undefined;
      const next = (err?: unknown) => {
        if (err) throw err;
        nextPromise = dispatch(index + 1);
      };
      await Promise.resolve(handlers[index](req, res, next));
      if (nextPromise) await nextPromise;
    }

    await dispatch(0);

    return {
      status: res.statusCode as number,
      text,
      json: text ? (JSON.parse(text) as unknown) : undefined,
    };
  };
}

describe("vite misc routes", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    clearDiagnosticsForTests();
  });

  it("keeps diagnostics off /api/health and matches its parsed pathname with queries", async () => {
    recordDiagnostic("auth", "Rejected invalid token", undefined, "warn");
    const request = createHarness({});

    const response = await request("GET", "/api/health?probe=ready");

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ ok: true });
  });

  it("does not expose /api/test-reset outside test or E2E mode", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E_MODE", "false");
    const services = createResetServices();
    const request = createHarness(services);

    const response = await request("POST", "/api/test-reset");

    expect(response.status).toBe(404);
    expect(response.json).toEqual({ error: "Not found" });
    expect(services.taskService.list).not.toHaveBeenCalled();
  });

  it("rolls back /api/tasks/import when any imported task fails", async () => {
    const services = createTestServices();
    const originalInsert = services.storage.insertTask.bind(services.storage);
    let inserts = 0;
    vi.spyOn(services.storage, "insertTask").mockImplementation((task) => {
      inserts += 1;
      if (inserts === 2) throw new Error("boom");
      return originalInsert(task);
    });
    const created = vi.fn();
    services.eventBus.on("task:create", created);
    const request = createHarness(services);

    const response = await request("POST", "/api/tasks/import", {
      tasks: [
        {
          title: "good",
          description: null,
          status: "pending",
          priority: null,
          dueDate: null,
          dueTime: false,
          projectName: null,
          tagNames: [],
          recurrence: null,
        },
        {
          title: "bad",
          description: null,
          status: "pending",
          priority: null,
          dueDate: null,
          dueTime: false,
          projectName: null,
          tagNames: [],
          recurrence: null,
        },
      ],
    });

    expect(response.status).toBe(200);
    expect(response.json).toMatchObject({ imported: 0 });
    expect(services.storage.listTasks()).toHaveLength(0);
    expect(created).not.toHaveBeenCalled();
  });

  it("allows /api/test-reset for loopback clients in E2E mode", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E_MODE", "true");
    const services = createResetServices();
    const request = createHarness(services);

    const response = await request("POST", "/api/test-reset");

    expect(response.status).toBe(200);
    expect(response.json).toEqual({ ok: true });
    expect(services.taskService.list).toHaveBeenCalled();
    expect(services.storage.deleteAppSetting).toHaveBeenCalledWith("saved_filters");
    expect(services.storage.deleteAppSetting).toHaveBeenCalledWith("plugin_permissions:stats");
    expect(services.settingsManager.reset).toHaveBeenCalledWith("stats");
  });

  it("rejects /api/test-reset from non-loopback clients in E2E mode", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E_MODE", "true");
    const services = createResetServices();
    const request = createHarness(services);

    const response = await request("POST", "/api/test-reset", undefined, "192.168.1.10");

    expect(response.status).toBe(403);
    expect(response.json).toEqual({ error: "Test reset is only available to loopback clients" });
    expect(services.taskService.list).not.toHaveBeenCalled();
  });
});
