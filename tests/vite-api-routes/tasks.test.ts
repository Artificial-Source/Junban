import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { registerTaskRoutes } from "../../vite-api-routes/tasks.js";
import { generateOperationIdentity } from "../../src/utils/ids.js";
import { createReceiptStorage } from "../helpers/receipt-storage.js";

function oversizedCompletionUndoTasks() {
  const description = "d".repeat(10_000);
  return Array.from({ length: 4_000 }, (_, index) => ({
    id: index === 0 ? "oversized-root" : `oversized-child-${index}`,
    title: `Task ${index}`,
    description,
    status: "pending",
    completedAt: null,
    updatedAt: "2026-07-14T12:00:00.000Z",
    parentId: index === 0 ? null : "oversized-root",
    recurrence: null,
    tags: [],
  }));
}

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

function createHarness(services: unknown) {
  const handlers: Handler[] = [];
  const server = {
    middlewares: {
      use: vi.fn((handler: Handler) => handlers.push(handler)),
    },
  } as any;

  registerTaskRoutes(server, async () => services);

  return async function request(
    method: string,
    url: string,
    body?: unknown,
    raw = false,
    idempotencyKey?: string,
  ) {
    const chunks =
      body === undefined ? [] : [Buffer.from(raw ? String(body) : JSON.stringify(body))];
    const req = Readable.from(chunks) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = {
      host: "localhost",
      "content-type": "application/json",
      ...(idempotencyKey === undefined ? {} : { "idempotency-key": idempotencyKey }),
    };

    let ended = false;
    let text = "";
    const headers = new Map<string, string>();
    const res = {
      statusCode: 200,
      setHeader(name: string, value: string) {
        headers.set(name.toLowerCase(), value);
      },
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
      headers,
      text,
      json: text ? (JSON.parse(text) as unknown) : undefined,
    };
  };
}

describe("vite task routes", () => {
  it("replays same-key task mutations, including a lost response", async () => {
    const task = { id: "task-1", title: "One", status: "pending" };
    const services = {
      taskService: { create: vi.fn().mockResolvedValue(task) },
      storage: createReceiptStorage(),
    };
    const request = createHarness(services);

    const identity = generateOperationIdentity();
    const first = await request("POST", "/api/tasks", { title: "One" }, false, identity);
    const replay = await request("POST", "/api/tasks", { title: "One" }, false, identity);

    expect(first).toMatchObject({ status: 201, json: task });
    expect(replay).toMatchObject({ status: 201, json: task });
    expect(services.taskService.create).toHaveBeenCalledOnce();
  });

  it("joins concurrent task duplicates and conflicts changed payload reuse", async () => {
    let resolveCreate!: (value: unknown) => void;
    const services = {
      taskService: {
        create: vi.fn(() => new Promise((resolve) => (resolveCreate = resolve))),
      },
      storage: createReceiptStorage(),
    };
    const request = createHarness(services);
    const identity = generateOperationIdentity();
    const first = request("POST", "/api/tasks", { title: "One" }, false, identity);
    const duplicate = request("POST", "/api/tasks", { title: "One" }, false, identity);
    await vi.waitFor(() => expect(services.taskService.create).toHaveBeenCalledOnce());

    const conflict = await request("POST", "/api/tasks", { title: "Changed" }, false, identity);
    resolveCreate({ id: "task-1", title: "One", status: "pending" });

    expect((await first).status).toBe(201);
    expect((await duplicate).status).toBe(201);
    expect(conflict).toMatchObject({ status: 409, json: { code: "CONFLICT" } });
    expect(services.taskService.create).toHaveBeenCalledOnce();
  });

  it("does not deduplicate task mutations when the key is omitted", async () => {
    const services = {
      taskService: {
        create: vi.fn().mockResolvedValue({ id: "task-1", title: "One", status: "pending" }),
      },
    };
    const request = createHarness(services);

    await request("POST", "/api/tasks", { title: "One" });
    await request("POST", "/api/tasks", { title: "One" });

    expect(services.taskService.create).toHaveBeenCalledTimes(2);
  });

  it("rejects completion precommit when its exact keyed undo cannot fit", async () => {
    const tasks = oversizedCompletionUndoTasks();
    const services = {
      taskService: {
        list: vi.fn().mockResolvedValue(tasks),
        complete: vi.fn(),
      },
      storage: createReceiptStorage(),
    };
    const request = createHarness(services);

    const response = await request(
      "POST",
      "/api/tasks/oversized-root/complete",
      undefined,
      false,
      generateOperationIdentity(),
    );

    expect(response).toMatchObject({
      status: 503,
      json: {
        code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
        committed: false,
        retryable: false,
      },
    });
    expect(services.taskService.complete).not.toHaveBeenCalled();
    expect(services.storage.listOperationReceipts()).toEqual([]);
  });

  it("routes /api/tasks query strings to the list handler", async () => {
    const services = {
      taskService: {
        list: vi.fn().mockResolvedValue([]),
      },
    };
    const request = createHarness(services);

    const response = await request("GET", "/api/tasks?search=milk&status=pending");

    expect(response.status).toBe(200);
    expect(response.json).toEqual([]);
    expect(services.taskService.list).toHaveBeenCalledWith({ search: "milk", status: "pending" });
  });

  it("rejects invalid bulk IDs before calling the service", async () => {
    const services = {
      taskService: {
        completeMany: vi.fn(),
      },
    };
    const request = createHarness(services);

    const response = await request("POST", "/api/tasks/bulk/complete", { ids: [null] });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: "Invalid task IDs" });
    expect(services.taskService.completeMany).not.toHaveBeenCalled();
  });

  it("rejects invalid PATCH payloads before calling update", async () => {
    const services = {
      taskService: {
        update: vi.fn(),
      },
    };
    const request = createHarness(services);

    const response = await request("PATCH", "/api/tasks/task-1", { priority: "urgent" });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: "Validation failed" });
    expect(services.taskService.update).not.toHaveBeenCalled();
  });

  it("returns 400 for malformed PATCH JSON", async () => {
    const services = {
      taskService: {
        update: vi.fn(),
      },
    };
    const request = createHarness(services);

    const response = await request("PATCH", "/api/tasks/task-1", "{", true);

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: "Invalid JSON in request body" });
    expect(services.taskService.update).not.toHaveBeenCalled();
  });

  it("returns 413 for oversized PATCH JSON", async () => {
    const services = {
      taskService: {
        update: vi.fn(),
      },
    };
    const request = createHarness(services);

    const oversizedBody = `{"title":"${"x".repeat(10 * 1024 * 1024 + 1)}"}`;
    const response = await request("PATCH", "/api/tasks/task-1", oversizedBody, true);

    expect(response.status).toBe(413);
    expect(response.json).toMatchObject({ error: expect.stringContaining("too large") });
    expect(services.taskService.update).not.toHaveBeenCalled();
  });

  it("accepts an exact undo payload above the ordinary JSON limit", async () => {
    const services = {
      taskService: { undoDelete: vi.fn().mockResolvedValue([]) },
    };
    const request = createHarness(services);
    const oversizedForOrdinaryRoutes = {
      delta: {
        taskRows: [],
        tags: [],
        taskTags: [],
        comments: [],
        activity: [],
        relations: [],
        reminderOccurrences: [],
      },
      padding: "x".repeat(10 * 1024 * 1024 + 1),
    };

    const response = await request("POST", "/api/tasks/delete/undo", oversizedForOrdinaryRoutes);

    expect(response).toMatchObject({ status: 200, json: [] });
    expect(services.taskService.undoDelete).toHaveBeenCalledOnce();
  });

  it("rejects invalid relation payloads before calling addRelation", async () => {
    const services = {
      taskService: {
        addRelation: vi.fn(),
      },
    };
    const request = createHarness(services);

    const response = await request("POST", "/api/tasks/task-1/relations", {
      relatedTaskId: "",
      type: "blocks",
    });

    expect(response.status).toBe(400);
    expect(response.json).toMatchObject({ error: "Invalid relation payload" });
    expect(services.taskService.addRelation).not.toHaveBeenCalled();
  });
});
