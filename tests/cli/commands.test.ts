import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestServices } from "../integration/helpers.js";
import type { TaskService } from "../../src/core/tasks.js";
import type { ProjectService } from "../../src/core/projects.js";
import type { AppServices } from "../../src/bootstrap.js";
import { addTask } from "../../src/cli/commands/add.js";
import { listTasks } from "../../src/cli/commands/list.js";
import { cancelTask, doneTask, reopenTask } from "../../src/cli/commands/done.js";
import { editTask } from "../../src/cli/commands/edit.js";
import { showTask } from "../../src/cli/commands/show.js";
import { deleteTask } from "../../src/cli/commands/delete.js";
import { inspectTool, listTools, readToolArgs, runTool } from "../../src/cli/commands/tools.js";
import { StatsService } from "../../src/core/stats.js";
import { createDefaultToolRegistry } from "../../src/ai/tool-registry.js";

describe("CLI commands", () => {
  let services: AppServices;
  let taskService: TaskService;
  let _projectService: ProjectService;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    const testServices = createTestServices();
    services = {
      ...testServices,
      statsService: new StatsService(testServices.storage),
      toolRegistry: createDefaultToolRegistry(),
    } as AppServices;
    taskService = testServices.taskService;
    _projectService = testServices.projectService;
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  describe("add", () => {
    it("creates a task and prints confirmation", async () => {
      await addTask("buy milk", services);

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("Created");
      expect(logSpy.mock.calls[0][0]).toContain("buy milk");

      const tasks = await taskService.list();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe("buy milk");
    });

    it("outputs JSON when --json flag is set", async () => {
      await addTask("test task", services, { json: true });

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.title).toBe("test task");
      expect(output.id).toBeDefined();
    });

    it("passes parser-supported task fields through to task creation", async () => {
      await addTask(
        "plan garden tomorrow daily ~45m /someday #home +yard p2 ~d3 deadline next friday",
        services,
        { json: true },
      );

      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.title).toBe("plan garden");
      expect(output.priority).toBe(2);
      expect(output.recurrence).toBe("daily");
      expect(output.estimatedMinutes).toBe(45);
      expect(output.deadline).toBeTruthy();
      expect(output.isSomeday).toBe(true);
      expect(output.dreadLevel).toBe(3);
      expect(output.tags.map((tag: { name: string }) => tag.name)).toContain("home");
      expect(output.projectId).toBeTruthy();
    });
  });

  describe("list", () => {
    it("lists pending tasks", async () => {
      await taskService.create({ title: "Task 1" });
      await taskService.create({ title: "Task 2" });

      await listTasks({}, services);

      expect(logSpy).toHaveBeenCalledTimes(2);
      const output = logSpy.mock.calls.map((c) => c[0]).join("\n");
      expect(output).toContain("Task 1");
      expect(output).toContain("Task 2");
      expect(output).toContain("[pending]");
    });

    it("outputs JSON when --json flag is set", async () => {
      await taskService.create({ title: "JSON task" });

      await listTasks({ json: true }, services);

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output).toHaveLength(1);
      expect(output[0].title).toBe("JSON task");
    });

    it("shows message when no tasks found", async () => {
      await listTasks({}, services);

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("No tasks found");
    });

    it("filters by search query", async () => {
      await taskService.create({ title: "buy milk" });
      await taskService.create({ title: "write report" });

      await listTasks({ search: "milk" }, services);

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("buy milk");
    });

    it("filters by completed, cancelled, all, and priority", async () => {
      const pending = await taskService.create({ title: "Pending", priority: 1 });
      const completed = await taskService.create({ title: "Completed", priority: 2 });
      const cancelled = await taskService.create({ title: "Cancelled", priority: 1 });
      await taskService.complete(completed.id);
      await taskService.update(cancelled.id, { status: "cancelled" });

      await listTasks({ completed: true, json: true }, services);
      let output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.map((task: { title: string }) => task.title)).toEqual(["Completed"]);

      await listTasks({ cancelled: true, json: true }, services);
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.map((task: { title: string }) => task.title)).toEqual(["Cancelled"]);

      await listTasks({ all: true, priority: "1", json: true }, services);
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.map((task: { id: string }) => task.id).sort()).toEqual(
        [pending.id, cancelled.id].sort(),
      );
    });

    it("filters by due range and limit", async () => {
      await taskService.create({
        title: "Soon",
        dueDate: "2026-01-10T12:00:00.000Z",
        priority: 1,
      });
      await taskService.create({
        title: "Later",
        dueDate: "2026-01-20T12:00:00.000Z",
        priority: 2,
      });
      await taskService.create({ title: "Never" });

      await listTasks(
        { dueAfter: "2026-01-01", dueBefore: "2026-01-31", limit: "1", json: true },
        services,
      );

      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output).toHaveLength(1);
      expect(output[0].title).toBe("Soon");
    });

    it("filters tasks due today", async () => {
      const today = new Date();
      today.setHours(12, 0, 0, 0);
      const tomorrow = new Date(today);
      tomorrow.setDate(tomorrow.getDate() + 1);

      await taskService.create({ title: "Today", dueDate: today.toISOString() });
      await taskService.create({ title: "Tomorrow", dueDate: tomorrow.toISOString() });

      await listTasks({ today: true, json: true }, services);

      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.map((task: { title: string }) => task.title)).toEqual(["Today"]);
    });

    it("filters by existing project name", async () => {
      const project = await services.projectService.create("work");
      await taskService.create({ title: "Work task", projectId: project.id });
      await taskService.create({ title: "Home task" });

      await listTasks({ project: "work", json: true }, services);

      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.map((task: { title: string }) => task.title)).toEqual(["Work task"]);
    });

    it("fails when JSON project filter does not exist", async () => {
      await expect(listTasks({ project: "missing", json: true }, services)).rejects.toThrow(
        "Project not found: missing",
      );
    });
  });

  describe("show", () => {
    it("prints useful human task detail", async () => {
      const project = await services.projectService.create("work");
      const task = await taskService.create({
        title: "Show me",
        projectId: project.id,
        tags: ["urgent"],
        estimatedMinutes: 30,
      });

      await showTask(task.id, services);

      expect(logSpy).toHaveBeenCalledOnce();
      const output = logSpy.mock.calls[0][0];
      expect(output).toContain("Show me");
      expect(output).toContain(`ID: ${task.id}`);
      expect(output).toContain("Project: +work");
      expect(output).toContain("Tags: #urgent");
      expect(output).toContain("Estimate: 30m");
    });

    it("outputs JSON when --json flag is set", async () => {
      const task = await taskService.create({ title: "Show JSON" });

      await showTask(task.id, services, { json: true });

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.title).toBe("Show JSON");
    });

    it("fails when the task does not exist", async () => {
      await expect(showTask("missing", services)).rejects.toThrow("Task not found: missing");
    });
  });

  describe("done", () => {
    it("marks a task as completed", async () => {
      const task = await taskService.create({ title: "Finish me" });

      await doneTask(task.id, services);

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("Completed");

      const fetched = await taskService.get(task.id);
      expect(fetched!.status).toBe("completed");
    });

    it("outputs JSON when --json flag is set", async () => {
      const task = await taskService.create({ title: "Done JSON" });

      await doneTask(task.id, services, { json: true });

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.status).toBe("completed");
    });

    it("reopens a completed task", async () => {
      const task = await taskService.create({ title: "Reopen me" });
      await taskService.complete(task.id);

      await reopenTask(task.id, services);

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("Reopened");
      const fetched = await taskService.get(task.id);
      expect(fetched!.status).toBe("pending");
      expect(fetched!.completedAt).toBeNull();
    });

    it("reopens a cancelled task", async () => {
      const task = await taskService.create({ title: "Reopen cancelled" });
      await cancelTask(task.id, services);
      logSpy.mockClear();

      await reopenTask(task.id, services);

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("Reopened");
      const fetched = await taskService.get(task.id);
      expect(fetched!.status).toBe("pending");
      expect(fetched!.completedAt).toBeNull();
    });

    it("cancels a task", async () => {
      const task = await taskService.create({ title: "Cancel me" });

      await cancelTask(task.id, services, { json: true });

      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.status).toBe("cancelled");
      const fetched = await taskService.get(task.id);
      expect(fetched!.status).toBe("cancelled");
    });

    it("fails when completing a missing task", async () => {
      await expect(doneTask("missing", services)).rejects.toThrow("Task not found: missing");
    });

    it("fails when reopening a missing task", async () => {
      await expect(reopenTask("missing", services)).rejects.toThrow("Task not found: missing");
    });

    it("fails when cancelling a missing task", async () => {
      await expect(cancelTask("missing", services)).rejects.toThrow("Task not found: missing");
    });
  });

  describe("edit", () => {
    it("updates task title", async () => {
      const task = await taskService.create({ title: "Old title" });

      await editTask(task.id, { title: "New title" }, services);

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("Updated");

      const fetched = await taskService.get(task.id);
      expect(fetched!.title).toBe("New title");
    });

    it("updates task priority", async () => {
      const task = await taskService.create({ title: "Task", priority: 4 });

      await editTask(task.id, { priority: "1" }, services);

      const fetched = await taskService.get(task.id);
      expect(fetched!.priority).toBe(1);
    });

    it("outputs JSON when --json flag is set", async () => {
      const task = await taskService.create({ title: "Edit JSON" });

      await editTask(task.id, { title: "Edited", json: true }, services);

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.title).toBe("Edited");
    });

    it("updates richer task fields", async () => {
      const task = await taskService.create({ title: "Rich edit" });

      await editTask(
        task.id,
        {
          project: "work",
          tags: "urgent,cli",
          deadline: "2026-02-01",
          estimate: "1h30m",
          recurrence: "every 2 weeks",
          someday: true,
          json: true,
        },
        services,
      );

      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.projectId).toBeTruthy();
      expect(output.tags.map((tag: { name: string }) => tag.name).sort()).toEqual([
        "cli",
        "urgent",
      ]);
      expect(output.deadline).toBeTruthy();
      expect(output.estimatedMinutes).toBe(90);
      expect(output.recurrence).toBe("every 2 weeks");
      expect(output.isSomeday).toBe(true);
    });

    it("clears due date, project, and tags", async () => {
      const project = await services.projectService.create("clearable");
      const task = await taskService.create({
        title: "Clear fields",
        dueDate: "2026-01-10T12:00:00.000Z",
        dueTime: true,
        projectId: project.id,
        tags: ["old"],
      });

      await editTask(
        task.id,
        { clearDue: true, clearProject: true, clearTags: true, someday: false, json: true },
        services,
      );

      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.dueDate).toBeNull();
      expect(output.dueTime).toBe(false);
      expect(output.projectId).toBeNull();
      expect(output.tags).toEqual([]);
      expect(output.isSomeday).toBe(false);
    });

    it("rejects conflicting update options", async () => {
      const task = await taskService.create({ title: "Conflict" });

      await expect(editTask(task.id, { due: "today", clearDue: true }, services)).rejects.toThrow(
        "Use either --due or --clear-due, not both.",
      );
    });

    it("fails when the task does not exist", async () => {
      await expect(editTask("missing", { title: "Nope" }, services)).rejects.toThrow(
        "Task not found: missing",
      );
    });
  });

  describe("delete", () => {
    it("removes a task", async () => {
      const task = await taskService.create({ title: "Delete me" });

      await deleteTask(task.id, services);

      expect(logSpy).toHaveBeenCalledOnce();
      expect(logSpy.mock.calls[0][0]).toContain("Deleted");

      const fetched = await taskService.get(task.id);
      expect(fetched).toBeNull();
    });

    it("outputs JSON when --json flag is set", async () => {
      const task = await taskService.create({ title: "Delete JSON" });

      await deleteTask(task.id, services, { json: true });

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.deleted).toBe(true);
    });

    it("fails when the task does not exist", async () => {
      await expect(deleteTask("missing", services)).rejects.toThrow("Task not found: missing");
    });
  });

  describe("tools", () => {
    it("lists registered AI tools as JSON", async () => {
      await listTools(services, { json: true });

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.some((tool: { name: string }) => tool.name === "create_task")).toBe(true);
      expect(output.some((tool: { name: string }) => tool.name === "query_tasks")).toBe(true);
    });

    it("runs a registered tool with validated JSON arguments", async () => {
      await runTool("create_task", services, {
        args: '{"title":"Agent-created task","priority":2}',
      });

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.success).toBe(true);
      expect(output.task.title).toBe("Agent-created task");

      const tasks = await taskService.list();
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe("Agent-created task");
    });

    it("wraps tool output in a stable JSON envelope", async () => {
      await runTool("create_task", services, {
        args: '{"title":"Envelope task","priority":2}',
        json: true,
      });

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.success).toBe(true);
      expect(output.result.success).toBe(true);
      expect(output.result.task.title).toBe("Envelope task");
    });

    it("rejects invalid tool arguments before execution", async () => {
      await expect(runTool("create_task", services, { args: "{}" })).rejects.toThrow(
        "Invalid arguments for create_task",
      );
    });

    it("inspects a registered tool definition", async () => {
      await inspectTool("create_task", services, { json: true });

      expect(logSpy).toHaveBeenCalledOnce();
      const output = JSON.parse(logSpy.mock.calls[0][0]);
      expect(output.name).toBe("create_task");
      expect(output.description).toContain("Create a new task");
      expect(output.parameters.required).toEqual(["title"]);
      expect(output.parameters.properties.title.type).toBe("string");
    });

    it("rejects conflicting tool argument sources", async () => {
      await expect(
        runTool("create_task", services, {
          args: '{"title":"One"}',
          argsFile: "-",
          stdin: true,
        }),
      ).rejects.toThrow("Use only one argument source: --args, --args-file, or --stdin.");
    });

    it("reads tool arguments from stdin aliases without touching real stdin", async () => {
      await expect(
        readToolArgs({ stdin: true }, async () => '{"title":"From stdin"}'),
      ).resolves.toEqual({ title: "From stdin" });

      await expect(
        readToolArgs({ argsFile: "-" }, async () => '{"title":"From dash"}'),
      ).resolves.toEqual({ title: "From dash" });
    });
  });
});
