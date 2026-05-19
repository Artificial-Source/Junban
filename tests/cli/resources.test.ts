import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppServices } from "../../src/bootstrap.js";
import {
  archiveProject,
  createProject,
  deleteProject,
  editProject,
  listProjects,
} from "../../src/cli/commands/projects.js";
import { createTag, deleteTag, listTags } from "../../src/cli/commands/tags.js";
import {
  createTemplate,
  deleteTemplate,
  editTemplate,
  listTemplates,
  runTemplate,
} from "../../src/cli/commands/templates.js";
import {
  getSetting,
  listSettings,
  setSetting,
  showStorageSettings,
} from "../../src/cli/commands/settings.js";
import { showRangeStats, showTodayStats } from "../../src/cli/commands/stats.js";
import { StatsService } from "../../src/core/stats.js";
import { TemplateService } from "../../src/core/templates.js";
import { createTestServices } from "../integration/helpers.js";

const ENV_KEYS = ["JUNBAN_PROFILE", "DB_PATH", "STORAGE_MODE", "MARKDOWN_PATH"] as const;
const originalEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));

describe("CLI resource commands", () => {
  let services: AppServices;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    const testServices = createTestServices();
    services = {
      ...testServices,
      templateService: new TemplateService(testServices.storage, testServices.taskService),
      statsService: new StatsService(testServices.storage),
    } as AppServices;
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const original = originalEnv.get(key);
      if (original === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original;
      }
    }
    vi.restoreAllMocks();
  });

  describe("projects", () => {
    it("creates, lists, edits, archives, and deletes projects", async () => {
      const parent = await services.projectService.create("Parent");

      await createProject("Work", services, {
        color: "#123456",
        parent: "Parent",
        favorite: true,
        view: "board",
        json: true,
      });

      let output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.name).toBe("Work");
      expect(output.color).toBe("#123456");
      expect(output.parentId).toBe(parent.id);
      expect(output.isFavorite).toBe(true);
      expect(output.viewStyle).toBe("board");

      await editProject("Work", services, {
        name: "Deep Work",
        clearParent: true,
        favorite: false,
        view: "calendar",
        json: true,
      });

      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.name).toBe("Deep Work");
      expect(output.parentId).toBeNull();
      expect(output.isFavorite).toBe(false);
      expect(output.viewStyle).toBe("calendar");

      await archiveProject("Deep Work", services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.archived).toBe(true);

      await listProjects(services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.map((project: { name: string }) => project.name)).toEqual(["Parent"]);

      await listProjects(services, { all: true, json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.map((project: { name: string }) => project.name).sort()).toEqual([
        "Deep Work",
        "Parent",
      ]);

      await deleteProject("Deep Work", services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.deleted).toBe(true);
      expect(await services.projectService.get(output.id)).toBeNull();
    });

    it("fails when a project cannot be resolved", async () => {
      await expect(deleteProject("missing", services)).rejects.toThrow(
        "Project not found: missing",
      );
    });

    it("rejects parent changes that would create project cycles", async () => {
      const parent = await services.projectService.create("Parent");
      const child = await services.projectService.create("Child", { parentId: parent.id });

      await expect(editProject("Parent", services, { parent: "Child" })).rejects.toThrow(
        "A project cannot be parented under one of its descendants.",
      );
      expect((await services.projectService.get(parent.id))?.parentId).toBeNull();
      expect((await services.projectService.get(child.id))?.parentId).toBe(parent.id);
    });
  });

  describe("tags", () => {
    it("creates and deletes tags by name", async () => {
      await createTag("Urgent", services, { color: "#ff0000", json: true });

      let output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.name).toBe("urgent");
      expect(output.color).toBe("#ff0000");

      await listTags(services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.map((tag: { name: string }) => tag.name)).toEqual(["urgent"]);

      await deleteTag("urgent", services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.deleted).toBe(true);
      await expect(deleteTag("urgent", services)).rejects.toThrow("Tag not found: urgent");
    });
  });

  describe("templates", () => {
    it("creates, edits, runs, and deletes templates", async () => {
      const project = await services.projectService.create("work");

      await createTemplate("weekly-review", services, {
        title: "Review week {{week}}",
        description: "Review notes for {{week}}",
        priority: "2",
        tags: "review,weekly",
        project: "work",
        recurrence: "weekly",
        json: true,
      });

      let output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.name).toBe("weekly-review");
      expect(output.projectId).toBe(project.id);
      expect(output.priority).toBe(2);
      expect(output.tags.sort()).toEqual(["review", "weekly"]);
      const templateId = output.id;

      await listTemplates(services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.map((template: { name: string }) => template.name)).toEqual(["weekly-review"]);

      await editTemplate(templateId, services, {
        title: "Plan week {{week}}",
        tags: "planning",
        clearProject: true,
        clearRecurrence: true,
        json: true,
      });

      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.title).toBe("Plan week {{week}}");
      expect(output.projectId).toBeNull();
      expect(output.recurrence).toBeNull();
      expect(output.tags).toEqual(["planning"]);

      await runTemplate(templateId, services, { var: ["week=19"], json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.title).toBe("Plan week 19");
      expect(output.tags.map((tag: { name: string }) => tag.name)).toEqual(["planning"]);

      await deleteTemplate(templateId, services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.deleted).toBe(true);
    });

    it("validates required titles and variable format", async () => {
      await expect(createTemplate("missing-title", services, {})).rejects.toThrow(
        "Template title is required",
      );

      const template = await services.templateService.create({ name: "vars", title: "Hello" });
      await expect(runTemplate(template.id, services, { var: ["bad"] })).rejects.toThrow(
        "Template variables must use key=value format",
      );
    });
  });

  describe("settings", () => {
    it("sets allowlisted settings and redacts sensitive reads", async () => {
      await setSetting("font_size", "16", services, { json: true });

      let output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output).toEqual({ success: true, key: "font_size" });
      expect(services.storage.getAppSetting("font_size")?.value).toBe("16");

      services.storage.setAppSetting("ai_api_key", "secret");
      await getSetting("ai_api_key", services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.value).toBe("[REDACTED]");

      await listSettings(services, { json: true });
      output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.font_size).toBe("16");
      expect(output.ai_api_key).toBeUndefined();

      await expect(setSetting("ai_api_key", "secret", services)).rejects.toThrow(
        'Setting key "ai_api_key" is not allowed.',
      );
    });

    it("shows runtime storage mode and path", async () => {
      process.env.STORAGE_MODE = "markdown";
      process.env.MARKDOWN_PATH = "/tmp/junban-tasks";

      await showStorageSettings({ json: true });

      const output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output).toEqual({ mode: "markdown", path: "/tmp/junban-tasks" });
    });
  });

  describe("stats", () => {
    it("shows today stats with current streak", async () => {
      await services.statsService.recordTaskCompleted(30);

      await showTodayStats(services, { json: true });

      const output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.tasksCompleted).toBe(1);
      expect(output.minutesTracked).toBe(30);
      expect(output.currentStreak).toBe(1);
    });

    it("shows range stats with best streak", async () => {
      const now = new Date().toISOString();
      services.storage.upsertDailyStat({
        id: "stat-1",
        date: "2026-01-01",
        tasksCompleted: 1,
        tasksCreated: 2,
        minutesTracked: 15,
        streak: 1,
        createdAt: now,
      });
      services.storage.upsertDailyStat({
        id: "stat-2",
        date: "2026-01-02",
        tasksCompleted: 1,
        tasksCreated: 1,
        minutesTracked: 20,
        streak: 2,
        createdAt: now,
      });
      services.storage.upsertDailyStat({
        id: "stat-3",
        date: "2026-01-03",
        tasksCompleted: 0,
        tasksCreated: 1,
        minutesTracked: 0,
        streak: 0,
        createdAt: now,
      });
      services.storage.upsertDailyStat({
        id: "stat-4",
        date: "2026-01-04",
        tasksCompleted: 1,
        tasksCreated: 1,
        minutesTracked: 10,
        streak: 1,
        createdAt: now,
      });

      await showRangeStats(services, {
        from: "2026-01-01",
        to: "2026-01-04",
        json: true,
      });

      const output = JSON.parse(logSpy.mock.calls.at(-1)![0]);
      expect(output.bestStreak).toBe(2);
      expect(output.stats).toHaveLength(4);

      await expect(
        showRangeStats(services, { from: "2026-02-01", to: "2026-01-01" }),
      ).rejects.toThrow("--from must be on or before --to.");
    });
  });
});
