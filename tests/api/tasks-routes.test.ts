import { describe, it, expect, vi } from "vitest";
import { taskRoutes } from "../../src/api/tasks.js";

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
    });
    expect(services.taskService.create).not.toHaveBeenCalled();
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
