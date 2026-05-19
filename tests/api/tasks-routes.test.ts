import { describe, it, expect, vi } from "vitest";
import { taskRoutes } from "../../src/api/tasks.js";

function createServices() {
  return {
    taskService: {
      create: vi.fn(),
      complete: vi.fn(),
      completeMany: vi.fn(),
      deleteMany: vi.fn(),
      updateMany: vi.fn(),
      reorder: vi.fn(),
      addRelation: vi.fn(),
    },
    projectService: {
      getByName: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
    storage: {
      supportsTransactionalRollback: false,
    },
  } as any;
}

describe("taskRoutes import validation", () => {
  it("rejects /tasks/import when tasks is not an array", async () => {
    const services = createServices();

    const app = taskRoutes(services);
    const response = await app.request(
      new Request("http://localhost/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tasks: "not-an-array" }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Invalid import payload" });
    expect(services.taskService.create).not.toHaveBeenCalled();
  });

  it("rejects malformed imported task objects before import execution", async () => {
    const services = createServices();
    const app = taskRoutes(services);

    const response = await app.request(
      new Request("http://localhost/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tasks: [{ title: "Missing fields" }] }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Invalid import payload" });
    expect(services.taskService.create).not.toHaveBeenCalled();
  });
});

describe("taskRoutes bulk and relation validation", () => {
  it("rejects bulk ids that are not strings", async () => {
    const services = createServices();
    const app = taskRoutes(services);

    const response = await app.request("http://localhost/bulk/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids: ["task-1", 42] }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Invalid ids payload" });
    expect(services.taskService.completeMany).not.toHaveBeenCalled();
  });

  it("rejects reorder payloads without an ordered id array", async () => {
    const services = createServices();
    const app = taskRoutes(services);

    const response = await app.request("http://localhost/reorder", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderedIds: "task-1" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Invalid reorder payload" });
    expect(services.taskService.reorder).not.toHaveBeenCalled();
  });

  it("rejects relation payloads without a related task id", async () => {
    const services = createServices();
    const app = taskRoutes(services);

    const response = await app.request("http://localhost/task-1/relations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "blocks" }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: "Invalid relation payload" });
    expect(services.taskService.addRelation).not.toHaveBeenCalled();
  });
});
