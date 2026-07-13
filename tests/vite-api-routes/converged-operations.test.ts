import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { registerProjectRoutes } from "../../vite-api-routes/projects.js";
import { registerSectionRoutes } from "../../vite-api-routes/sections.js";
import { registerTaskRoutes } from "../../vite-api-routes/tasks.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (error?: unknown) => void,
) => unknown;

type Registrar = typeof registerTaskRoutes;

function createHarness(
  registrar: Registrar,
  services: Record<string, unknown>,
  bootstrapError?: Error,
) {
  const handlers: Handler[] = [];
  const server = {
    middlewares: { use: vi.fn((handler: Handler) => handlers.push(handler)) },
  } as never;

  registrar(server, async () => {
    if (bootstrapError) throw bootstrapError;
    return services as never;
  });

  return async function request(method: string, url: string, body?: unknown) {
    const req = Readable.from(
      body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    ) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost", "content-type": "application/json" };

    let ended = false;
    let text = "";
    const headers = new Map<string, string>();
    const res = {
      statusCode: 200,
      setHeader(name: string, value: string) {
        headers.set(name.toLowerCase(), value);
      },
      end(chunk?: string | Buffer) {
        ended = true;
        if (chunk) text += chunk.toString();
      },
    } as Record<string, unknown>;

    async function dispatch(index: number): Promise<void> {
      if (ended || index >= handlers.length) return;
      let nextPromise: Promise<void> | undefined;
      const next = (error?: unknown) => {
        if (error) throw error;
        nextPromise = dispatch(index + 1);
      };
      await Promise.resolve(handlers[index](req, res, next));
      if (nextPromise) await nextPromise;
    }

    await dispatch(0);
    return {
      status: res.statusCode as number,
      contentType: headers.get("content-type"),
      text,
      json: text ? (JSON.parse(text) as unknown) : undefined,
    };
  };
}

describe("Vite converged application-operation routes", () => {
  it("preserves project list, update, and no-content delete contracts", async () => {
    const projects = [{ id: "project-1", name: "Inbox" }];
    const updated = { id: "project%25literal", name: "Renamed" };
    const projectService = {
      list: vi.fn().mockResolvedValue(projects),
      update: vi.fn().mockResolvedValue(updated),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const request = createHarness(registerProjectRoutes, { projectService });

    const listResponse = await request("GET", "/api/projects?source=sidebar");
    expect(listResponse).toMatchObject({
      status: 200,
      contentType: "application/json",
      json: projects,
    });
    expect(projectService.list).toHaveBeenCalledOnce();

    const updateResponse = await request("PATCH", "/api/projects/project%2525literal", {
      name: "Renamed",
    });
    expect(updateResponse).toMatchObject({
      status: 200,
      contentType: "application/json",
      json: updated,
    });
    expect(projectService.update).toHaveBeenCalledWith("project%25literal", { name: "Renamed" });

    const deleteResponse = await request("DELETE", "/api/projects/project%2525literal");
    expect(deleteResponse).toEqual({
      status: 204,
      contentType: undefined,
      text: "",
      json: undefined,
    });
    expect(projectService.delete).toHaveBeenCalledWith("project%25literal");
  });

  it("preserves section reorder, filtered list, update, and delete contracts", async () => {
    const sections = [{ id: "section-1", projectId: "project:alpha", name: "Next" }];
    const updated = { ...sections[0], name: "Doing", isCollapsed: true };
    const sectionService = {
      reorder: vi.fn().mockResolvedValue(undefined),
      list: vi.fn().mockResolvedValue(sections),
      update: vi.fn().mockResolvedValue(updated),
      delete: vi.fn().mockResolvedValue(undefined),
    };
    const request = createHarness(registerSectionRoutes, { sectionService });

    const reorderResponse = await request("POST", "/api/sections/reorder", {
      orderedIds: ["section-2", "section-1"],
    });
    expect(reorderResponse).toMatchObject({
      status: 200,
      contentType: "application/json",
      json: { ok: true },
    });
    expect(sectionService.reorder).toHaveBeenCalledWith(["section-2", "section-1"]);

    const listResponse = await request("GET", "/api/sections?projectId=project%3Aalpha");
    expect(listResponse).toMatchObject({
      status: 200,
      contentType: "application/json",
      json: sections,
    });
    expect(sectionService.list).toHaveBeenCalledWith("project:alpha");

    const updateResponse = await request("PATCH", "/api/sections/section%2525literal", {
      name: "Doing",
      isCollapsed: true,
    });
    expect(updateResponse).toMatchObject({
      status: 200,
      contentType: "application/json",
      json: updated,
    });
    expect(sectionService.update).toHaveBeenCalledWith("section%25literal", {
      name: "Doing",
      isCollapsed: true,
    });

    const deleteResponse = await request("DELETE", "/api/sections/section%2525literal");
    expect(deleteResponse).toEqual({
      status: 204,
      contentType: undefined,
      text: "",
      json: undefined,
    });
    expect(sectionService.delete).toHaveBeenCalledWith("section%25literal");
  });

  it("preserves task relation, reminder, and tree collection contracts", async () => {
    const relations = [{ taskId: "task-1", relatedTaskId: "task-2", type: "blocks" }];
    const reminders = [{ id: "task-due", title: "Follow up" }];
    const tree = [{ id: "task-parent", children: [{ id: "task-child" }] }];
    const taskService = {
      listAllRelations: vi.fn().mockResolvedValue(relations),
      getDueReminders: vi.fn().mockResolvedValue(reminders),
      listTree: vi.fn().mockResolvedValue(tree),
    };
    const request = createHarness(registerTaskRoutes, { taskService });

    const relationResponse = await request("GET", "/api/tasks/relations");
    expect(relationResponse).toMatchObject({
      status: 200,
      contentType: "application/json",
      json: relations,
    });

    const reminderResponse = await request("GET", "/api/tasks/reminders/due");
    expect(reminderResponse).toMatchObject({
      status: 200,
      contentType: "application/json",
      json: reminders,
    });

    const treeResponse = await request("GET", "/api/tasks/tree");
    expect(treeResponse).toMatchObject({
      status: 200,
      contentType: "application/json",
      json: tree,
    });
    expect(taskService.listAllRelations).toHaveBeenCalledOnce();
    expect(taskService.getDueReminders).toHaveBeenCalledOnce();
    expect(taskService.listTree).toHaveBeenCalledOnce();
  });

  it.each([
    ["task", registerTaskRoutes, "GET", "/api/tasks/reminders/due", undefined],
    ["project", registerProjectRoutes, "GET", "/api/projects", undefined],
    [
      "section",
      registerSectionRoutes,
      "POST",
      "/api/sections/reorder",
      { orderedIds: ["section-1"] },
    ],
  ] as const)(
    "masks and terminates %s bootstrap failures",
    async (_routeName, registrar, method, path, body) => {
      const request = createHarness(registrar, {}, new Error("private bootstrap path"));

      await expect(request(method, path, body)).resolves.toEqual({
        status: 500,
        contentType: "application/json",
        text: '{"error":"Internal server error","code":"INTERNAL_ERROR"}',
        json: { error: "Internal server error", code: "INTERNAL_ERROR" },
      });
    },
  );
});
