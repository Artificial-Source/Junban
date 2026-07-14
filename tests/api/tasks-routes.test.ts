import { describe, it, expect, vi } from "vitest";
import { taskRoutes } from "../../src/api/tasks.js";
import { PostCommitDurabilityError } from "../../src/core/errors.js";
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

function createTaskRequest(title: string, idempotencyKey?: string): Request {
  return new Request("http://localhost/", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(idempotencyKey === undefined ? {} : { "Idempotency-Key": idempotencyKey }),
    },
    body: JSON.stringify({ title }),
  });
}

describe("taskRoutes idempotency", () => {
  it("replays same-key results and treats a lost response as the same operation", async () => {
    const task = { id: "task-1", title: "One", status: "pending" };
    const services = {
      taskService: { create: vi.fn().mockResolvedValue(task) },
      storage: createReceiptStorage(),
    } as any;
    const app = taskRoutes(services);

    const identity = generateOperationIdentity();
    const lostResponse = await app.request(createTaskRequest("One", identity));
    const replay = await app.request(createTaskRequest("One", identity));

    expect(lostResponse.status).toBe(201);
    expect(replay.status).toBe(201);
    await expect(replay.json()).resolves.toEqual(task);
    expect(services.taskService.create).toHaveBeenCalledOnce();
  });

  it("joins concurrent duplicates and conflicts changed payload reuse", async () => {
    let resolveCreate!: (value: unknown) => void;
    const task = { id: "task-1", title: "One", status: "pending" };
    const services = {
      taskService: {
        create: vi.fn(() => new Promise((resolve) => (resolveCreate = resolve))),
      },
      storage: createReceiptStorage(),
    } as any;
    const app = taskRoutes(services);

    const identity = generateOperationIdentity();
    const first = app.request(createTaskRequest("One", identity));
    const duplicate = app.request(createTaskRequest("One", identity));
    await vi.waitFor(() => expect(services.taskService.create).toHaveBeenCalledOnce());
    const conflict = await app.request(createTaskRequest("Changed", identity));
    resolveCreate(task);

    expect((await first).status).toBe(201);
    expect((await duplicate).status).toBe(201);
    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({ code: "CONFLICT" });
    expect(services.taskService.create).toHaveBeenCalledOnce();
  });

  it("uses a unique operation identity when the header is omitted", async () => {
    const services = {
      taskService: {
        create: vi.fn().mockResolvedValue({ id: "task-1", title: "One", status: "pending" }),
      },
    } as any;
    const app = taskRoutes(services);

    await app.request(createTaskRequest("One"));
    await app.request(createTaskRequest("One"));

    expect(services.taskService.create).toHaveBeenCalledTimes(2);
  });

  it("validates keys and preserves post-commit durability metadata", async () => {
    const services = {
      taskService: {
        create: vi.fn().mockRejectedValue(
          new PostCommitDurabilityError(new Error("disk unavailable"), undefined, {
            id: "task-1",
            title: "One",
            status: "pending",
          }),
        ),
      },
      storage: createReceiptStorage(),
    } as any;
    const app = taskRoutes(services);

    const invalid = await app.request(createTaskRequest("One", "x".repeat(201)));
    expect(invalid.status).toBe(400);
    expect(services.taskService.create).not.toHaveBeenCalled();

    const pending = await app.request(createTaskRequest("One", generateOperationIdentity()));
    expect(pending.status).toBe(503);
    await expect(pending.json()).resolves.toMatchObject({
      code: "POST_COMMIT_DURABILITY_FAILED",
      committed: true,
      retryable: true,
      hasCommittedValue: true,
      committedValue: { id: "task-1", title: "One", status: "pending" },
    });
  });
});

describe("taskRoutes completion undo capacity", () => {
  it("rejects completion precommit when its exact keyed undo cannot fit", async () => {
    const tasks = oversizedCompletionUndoTasks();
    const services = {
      taskService: {
        list: vi.fn().mockResolvedValue(tasks),
        complete: vi.fn(),
      },
      storage: createReceiptStorage(),
    } as any;
    const app = taskRoutes(services);

    const response = await app.request(
      new Request("http://localhost/oversized-root/complete", {
        method: "POST",
        headers: { "Idempotency-Key": generateOperationIdentity() },
      }),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      code: "IDEMPOTENCY_CAPACITY_EXCEEDED",
      committed: false,
      retryable: false,
    });
    expect(services.taskService.complete).not.toHaveBeenCalled();
    expect(services.storage.listOperationReceipts()).toEqual([]);
  });
});

describe("taskRoutes import validation", () => {
  it("rejects /tasks/import when tasks is not an array", async () => {
    const services = {
      taskService: {
        create: vi.fn(),
        complete: vi.fn(),
      },
      projectService: {
        getByName: vi.fn(),
        create: vi.fn(),
        delete: vi.fn(),
      },
    } as any;

    const app = taskRoutes(services);
    const response = await app.request(
      new Request("http://localhost/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tasks: "not-an-array" }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "tasks must be an array",
      code: "VALIDATION_ERROR",
      committed: false,
      retryable: false,
    });
    expect(services.taskService.create).not.toHaveBeenCalled();
  });
});

describe("taskRoutes compact bulk receipts", () => {
  it("returns results with one shared exact delta for complete, update, and delete", async () => {
    const task = { id: "task-1", title: "One", status: "pending", description: null };
    const completionDelta = {
      changedTasks: [
        { id: task.id, before: { status: "pending" }, after: { status: "completed" } },
      ],
      createdOccurrences: [],
      reminderOccurrences: [],
    };
    const updateDelta = {
      changedTasks: [{ id: task.id, before: task, after: { ...task, title: "Updated" } }],
      reminderOccurrences: [],
    };
    const deleteDelta = {
      taskRows: [],
      tags: [],
      taskTags: [],
      comments: [],
      activity: [],
      relations: [],
      reminderOccurrences: [],
    };
    const deleteReceipt = { tasks: [task], deleteDelta };
    const services = {
      taskService: {
        list: vi.fn().mockResolvedValue([task]),
        listAllRelations: vi.fn().mockResolvedValue([]),
        previewDelete: vi.fn().mockResolvedValue(deleteReceipt),
        completeMany: vi
          .fn()
          .mockResolvedValue([{ ...task, status: "completed", completionDelta }]),
        updateMany: vi.fn().mockResolvedValue([{ ...task, title: "Updated", updateDelta }]),
        deleteMany: vi.fn().mockImplementation(async (_ids, validate) => {
          validate?.(deleteReceipt);
          return deleteReceipt;
        }),
      },
      storage: createReceiptStorage(),
    } as any;
    const app = taskRoutes(services);
    const request = (path: string, body: unknown) =>
      app.request(
        new Request(`http://localhost/${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": generateOperationIdentity(),
          },
          body: JSON.stringify(body),
        }),
      );

    await expect((await request("bulk/complete", { ids: [task.id] })).json()).resolves.toEqual({
      results: [{ ...task, status: "completed" }],
      completionDelta,
    });
    await expect(
      (await request("bulk/update", { ids: [task.id], changes: { title: "Updated" } })).json(),
    ).resolves.toEqual({
      results: [{ ...task, title: "Updated" }],
      updateDelta,
    });
    await expect((await request("bulk/delete", { ids: [task.id] })).json()).resolves.toEqual({
      results: [task],
      deleteDelta,
    });
  });
});

describe("taskRoutes contract validation", () => {
  it("rejects bulk IDs that are not non-empty strings", async () => {
    const services = {
      taskService: {
        completeMany: vi.fn(),
      },
    } as any;

    const app = taskRoutes(services);
    const response = await app.request(
      new Request("http://localhost/bulk/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [null, "task-1"] }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Invalid task IDs" });
    expect(services.taskService.completeMany).not.toHaveBeenCalled();
  });

  it("rejects invalid reorder payloads", async () => {
    const services = {
      taskService: {
        reorder: vi.fn(),
      },
    } as any;

    const app = taskRoutes(services);
    const response = await app.request(
      new Request("http://localhost/reorder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderedIds: [""] }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Invalid reorder payload" });
    expect(services.taskService.reorder).not.toHaveBeenCalled();
  });

  it("rejects invalid relation payloads", async () => {
    const services = {
      taskService: {
        addRelation: vi.fn(),
      },
    } as any;

    const app = taskRoutes(services);
    const response = await app.request(
      new Request("http://localhost/task-1/relations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ relatedTaskId: "task-2", type: "depends_on" }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Invalid relation payload" });
    expect(services.taskService.addRelation).not.toHaveBeenCalled();
  });
});
