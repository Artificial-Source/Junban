import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestServices } from "./helpers.js";
import { TaskService } from "../../src/core/tasks.js";
import { TagService } from "../../src/core/tags.js";
import type { ProjectService } from "../../src/core/projects.js";
import type { IStorage } from "../../src/storage/interface.js";
import { ConflictError, NotFoundError } from "../../src/core/errors.js";

const originalTimeZone = process.env.TZ;

describe("TaskService (integration)", () => {
  let taskService: TaskService;
  let tagService: TagService;
  let projectService: ProjectService;
  let storage: IStorage;

  beforeEach(() => {
    process.env.TZ = "UTC";
    const services = createTestServices();
    taskService = services.taskService;
    tagService = services.tagService;
    projectService = services.projectService;
    storage = services.storage;
  });

  afterEach(() => {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  });

  describe("create", () => {
    it("creates a task with minimal input", async () => {
      const task = await taskService.create({ title: "Buy milk" });

      expect(task.id).toBeDefined();
      expect(task.title).toBe("Buy milk");
      expect(task.status).toBe("pending");
      expect(task.priority).toBeNull();
      expect(task.dueDate).toBeNull();
      expect(task.dueTime).toBe(false);
      expect(task.tags).toEqual([]);
      expect(task.completedAt).toBeNull();
      expect(task.projectId).toBeNull();
    });

    it("creates a task with all fields", async () => {
      const project = await projectService.create("Work");
      const task = await taskService.create({
        title: "Finish report",
        description: "Q4 quarterly report",
        priority: 1,
        dueDate: "2025-12-31T17:00:00.000Z",
        dueTime: true,
        projectId: project.id,
        tags: ["urgent", "work"],
      });

      expect(task.title).toBe("Finish report");
      expect(task.description).toBe("Q4 quarterly report");
      expect(task.priority).toBe(1);
      expect(task.dueDate).toBe("2025-12-31T17:00:00.000Z");
      expect(task.dueTime).toBe(true);
      expect(task.projectId).toBe(project.id);
      expect(task.tags).toHaveLength(2);
      expect(task.tags.map((t) => t.name).sort()).toEqual(["urgent", "work"]);
    });

    it("auto-creates missing tags", async () => {
      await taskService.create({ title: "Task 1", tags: ["new-tag"] });

      const tags = await tagService.list();
      expect(tags).toHaveLength(1);
      expect(tags[0].name).toBe("new-tag");
    });

    it("reuses existing tags", async () => {
      await taskService.create({ title: "Task 1", tags: ["shared"] });
      await taskService.create({ title: "Task 2", tags: ["shared"] });

      const tags = await tagService.list();
      expect(tags).toHaveLength(1);
      expect(tags[0].name).toBe("shared");
    });
  });

  describe("list", () => {
    it("returns all tasks", async () => {
      await taskService.create({ title: "Task 1" });
      await taskService.create({ title: "Task 2" });
      await taskService.create({ title: "Task 3" });

      const tasks = await taskService.list();
      expect(tasks).toHaveLength(3);
    });

    it("returns tasks sorted by priority (highest first)", async () => {
      await taskService.create({ title: "Low", priority: 4 });
      await taskService.create({ title: "High", priority: 1 });
      await taskService.create({ title: "Mid", priority: 2 });
      await taskService.create({ title: "None" });

      const tasks = await taskService.list();
      const titles = tasks.map((t) => t.title);
      expect(titles).toEqual(["High", "Mid", "Low", "None"]);
    });

    it("filters by status", async () => {
      const task = await taskService.create({ title: "Done" });
      await taskService.create({ title: "Not done" });
      await taskService.complete(task.id);

      const pending = await taskService.list({ status: "pending" });
      expect(pending).toHaveLength(1);
      expect(pending[0].title).toBe("Not done");

      const completed = await taskService.list({ status: "completed" });
      expect(completed).toHaveLength(1);
      expect(completed[0].title).toBe("Done");
    });

    it("filters by tag", async () => {
      await taskService.create({ title: "Tagged", tags: ["important"] });
      await taskService.create({ title: "Untagged" });

      const filtered = await taskService.list({ tag: "important" });
      expect(filtered).toHaveLength(1);
      expect(filtered[0].title).toBe("Tagged");
    });

    it("returns tasks with hydrated tags", async () => {
      await taskService.create({ title: "Multi-tag", tags: ["a", "b", "c"] });

      const tasks = await taskService.list();
      expect(tasks[0].tags).toHaveLength(3);
      expect(tasks[0].tags.map((t) => t.name).sort()).toEqual(["a", "b", "c"]);
    });

    it("returns correct tags for multiple tasks (batch query)", async () => {
      await taskService.create({ title: "Task A", tags: ["x", "y"] });
      await taskService.create({ title: "Task B", tags: ["y", "z"] });
      await taskService.create({ title: "Task C" });

      const tasks = await taskService.list();
      const byTitle = new Map(tasks.map((t) => [t.title, t]));

      expect(
        byTitle
          .get("Task A")!
          .tags.map((t) => t.name)
          .sort(),
      ).toEqual(["x", "y"]);
      expect(
        byTitle
          .get("Task B")!
          .tags.map((t) => t.name)
          .sort(),
      ).toEqual(["y", "z"]);
      expect(byTitle.get("Task C")!.tags).toHaveLength(0);
    });
  });

  describe("get", () => {
    it("returns a task by ID with tags", async () => {
      const created = await taskService.create({
        title: "Fetch me",
        tags: ["test"],
      });

      const task = await taskService.get(created.id);
      expect(task).not.toBeNull();
      expect(task!.id).toBe(created.id);
      expect(task!.title).toBe("Fetch me");
      expect(task!.tags).toHaveLength(1);
      expect(task!.tags[0].name).toBe("test");
    });

    it("returns null for missing ID", async () => {
      const task = await taskService.get("nonexistent");
      expect(task).toBeNull();
    });
  });

  describe("update", () => {
    it("updates the title", async () => {
      const task = await taskService.create({ title: "Old" });
      const updated = await taskService.update(task.id, { title: "New" });

      expect(updated.title).toBe("New");
      expect(updated.id).toBe(task.id);
    });

    it("updates priority", async () => {
      const task = await taskService.create({ title: "Task", priority: 4 });
      const updated = await taskService.update(task.id, { priority: 1 });

      expect(updated.priority).toBe(1);
    });

    it("replaces all tags on update", async () => {
      const task = await taskService.create({
        title: "Task",
        tags: ["old-tag"],
      });
      const updated = await taskService.update(task.id, {
        tags: ["new-tag-a", "new-tag-b"],
      });

      expect(updated.tags).toHaveLength(2);
      expect(updated.tags.map((t) => t.name).sort()).toEqual(["new-tag-a", "new-tag-b"]);
    });

    it("throws NotFoundError for missing task", async () => {
      await expect(taskService.update("nonexistent", { title: "Fail" })).rejects.toThrow(
        NotFoundError,
      );
    });
  });

  describe("complete", () => {
    it("sets status to completed and records completedAt", async () => {
      const task = await taskService.create({ title: "Finish me" });
      const completed = await taskService.complete(task.id);

      expect(completed.status).toBe("completed");
      expect(completed.completedAt).toBeDefined();
      expect(completed.completedAt).not.toBeNull();
    });

    it("throws NotFoundError for missing task", async () => {
      await expect(taskService.complete("nonexistent")).rejects.toThrow(NotFoundError);
    });

    it("creates next occurrence for a daily recurring task", async () => {
      const dueDate = new Date("2025-06-15T10:00:00.000Z");
      const task = await taskService.create({
        title: "Daily standup",
        recurrence: "daily",
        dueDate: dueDate.toISOString(),
        priority: 2,
        tags: ["work"],
      });

      await taskService.complete(task.id);

      const tasks = await taskService.list({ status: "pending" });
      expect(tasks).toHaveLength(1);
      expect(tasks[0].title).toBe("Daily standup");
      expect(tasks[0].recurrence).toBe("daily");
      expect(tasks[0].priority).toBe(2);
      expect(tasks[0].tags.map((t) => t.name)).toEqual(["work"]);

      const nextDue = new Date(tasks[0].dueDate!);
      expect(nextDue.toISOString()).toBe("2025-06-16T10:00:00.000Z");
    });

    it("keeps the original monthly day across a clamped occurrence chain", async () => {
      const source = await taskService.create({
        title: "Month end",
        recurrence: "monthly",
        dueDate: "2025-01-31T10:00:00.000Z",
      });

      const firstCompletion = await taskService.complete(source.id);
      const february = await taskService.get(
        firstCompletion.completionDelta.createdOccurrences[0].id,
      );
      expect(february?.dueDate).toBe("2025-02-28T10:00:00.000Z");

      const secondCompletion = await taskService.complete(february!.id);
      const march = await taskService.get(
        secondCompletion.completionDelta.createdOccurrences[0].id,
      );
      expect(march?.dueDate).toBe("2025-03-31T10:00:00.000Z");
    });

    it.each([
      ["America/Los_Angeles", 2025, "2025-02-28"],
      ["America/Los_Angeles", 2024, "2024-02-29"],
      ["Pacific/Kiritimati", 2025, "2025-02-28"],
      ["Pacific/Kiritimati", 2024, "2024-02-29"],
    ])(
      "keeps a floating monthly chain timezone-neutral in %s (%i)",
      async (timeZone, year, februaryDueDate) => {
        const originalTimeZone = process.env.TZ;
        process.env.TZ = timeZone;
        try {
          const source = await taskService.create({
            title: "Floating month end",
            recurrence: "monthly",
            dueDate: `${year}-01-31`,
          });

          const firstCompletion = await taskService.complete(source.id);
          const february = await taskService.get(
            firstCompletion.completionDelta.createdOccurrences[0].id,
          );
          expect(february?.dueDate).toBe(februaryDueDate);

          const secondCompletion = await taskService.complete(february!.id);
          const march = await taskService.get(
            secondCompletion.completionDelta.createdOccurrences[0].id,
          );
          expect(march?.dueDate).toBe(`${year}-03-31`);
        } finally {
          if (originalTimeZone === undefined) delete process.env.TZ;
          else process.env.TZ = originalTimeZone;
        }
      },
    );

    it.each(["America/Los_Angeles", "Pacific/Kiritimati"])(
      "keeps a floating weekly recurrence timezone-neutral in %s",
      async (timeZone) => {
        const originalTimeZone = process.env.TZ;
        process.env.TZ = timeZone;
        try {
          const source = await taskService.create({
            title: "Floating weekly",
            recurrence: "weekly",
            dueDate: "2025-01-31",
          });

          const completion = await taskService.complete(source.id);
          const next = await taskService.get(completion.completionDelta.createdOccurrences[0].id);
          expect(next?.dueDate).toBe("2025-02-07");
        } finally {
          if (originalTimeZone === undefined) delete process.env.TZ;
          else process.env.TZ = originalTimeZone;
        }
      },
    );

    it("restores a leap-year month-end anchor on the following occurrence", async () => {
      const source = await taskService.create({
        title: "Leap month end",
        recurrence: "monthly",
        dueDate: "2024-01-31T10:00:00.000Z",
      });

      const firstCompletion = await taskService.complete(source.id);
      const february = await taskService.get(
        firstCompletion.completionDelta.createdOccurrences[0].id,
      );
      expect(february?.dueDate).toBe("2024-02-29T10:00:00.000Z");

      const secondCompletion = await taskService.complete(february!.id);
      const march = await taskService.get(
        secondCompletion.completionDelta.createdOccurrences[0].id,
      );
      expect(march?.dueDate).toBe("2024-03-31T10:00:00.000Z");
    });

    it("resets the monthly anchor after a generated occurrence is manually rescheduled", async () => {
      const source = await taskService.create({
        title: "Rescheduled month end",
        recurrence: "monthly",
        dueDate: "2025-01-31T10:00:00.000Z",
      });
      const completion = await taskService.complete(source.id);
      const februaryId = completion.completionDelta.createdOccurrences[0].id;
      await taskService.update(februaryId, { dueDate: "2025-02-27T10:00:00.000Z" });

      const rescheduledCompletion = await taskService.complete(februaryId);
      const march = await taskService.get(
        rescheduledCompletion.completionDelta.createdOccurrences[0].id,
      );
      expect(march?.dueDate).toBe("2025-03-27T10:00:00.000Z");
    });

    it("resets the monthly anchor when the recurrence rule changes", async () => {
      const source = await taskService.create({
        title: "Changed rule",
        recurrence: "weekly",
        dueDate: "2025-01-31T10:00:00.000Z",
      });
      const completion = await taskService.complete(source.id);
      const februaryId = completion.completionDelta.createdOccurrences[0].id;
      await taskService.update(februaryId, { recurrence: "monthly" });

      const changedCompletion = await taskService.complete(februaryId);
      const march = await taskService.get(
        changedCompletion.completionDelta.createdOccurrences[0].id,
      );
      expect(march?.dueDate).toBe("2025-03-07T10:00:00.000Z");
    });

    it.each(["missing", "cyclic", "malformed"] as const)(
      "falls back to the current monthly day for a %s lineage",
      async (lineage) => {
        const source = await taskService.create({
          title: `${lineage} lineage`,
          recurrence: "monthly",
          dueDate: "2025-01-31T10:00:00.000Z",
        });
        const completion = await taskService.complete(source.id);
        const februaryId = completion.completionDelta.createdOccurrences[0].id;

        if (lineage === "missing") storage.deleteTask(source.id);
        if (lineage === "cyclic") {
          const listTasks = storage.listTasks.bind(storage);
          vi.spyOn(storage, "listTasks").mockImplementation(() =>
            listTasks().map((row) =>
              row.id === source.id ? { ...row, recurrenceSourceId: februaryId } : row,
            ),
          );
        }
        if (lineage === "malformed") storage.updateTask(source.id, { dueDate: "not-a-date" });

        const fallbackCompletion = await taskService.complete(februaryId);
        const march = await taskService.get(
          fallbackCompletion.completionDelta.createdOccurrences[0].id,
        );
        expect(march?.dueDate).toBe("2025-03-28T10:00:00.000Z");
      },
    );

    it("resets the monthly anchor when lineage changes from floating date to timestamp", async () => {
      const originalTimeZone = process.env.TZ;
      process.env.TZ = "UTC";
      try {
        const source = await taskService.create({
          title: "Representation change",
          recurrence: "monthly",
          dueDate: "2025-01-31",
        });
        const completion = await taskService.complete(source.id);
        const februaryId = completion.completionDelta.createdOccurrences[0].id;
        expect((await taskService.get(februaryId))?.dueDate).toBe("2025-02-28");
        await taskService.update(februaryId, { dueDate: "2025-02-28T00:00:00.000Z" });

        const nextCompletion = await taskService.complete(februaryId);
        const march = await taskService.get(
          nextCompletion.completionDelta.createdOccurrences[0].id,
        );
        expect(march?.dueDate).toBe("2025-03-28T00:00:00.000Z");
      } finally {
        if (originalTimeZone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimeZone;
      }
    });

    it("preserves monthly reminder and deadline offsets through clamping", async () => {
      const source = await taskService.create({
        title: "Month-end offsets",
        recurrence: "monthly",
        dueDate: "2025-01-31T10:00:00.000Z",
        remindAt: "2025-01-31T09:00:00.000Z",
        deadline: "2025-02-02T10:00:00.000Z",
      });

      const completion = await taskService.complete(source.id);
      const february = await taskService.get(completion.completionDelta.createdOccurrences[0].id);
      expect(february).toMatchObject({
        dueDate: "2025-02-28T10:00:00.000Z",
        remindAt: "2025-02-28T09:00:00.000Z",
        deadline: "2025-03-02T10:00:00.000Z",
      });
    });

    it("preserves monthly wall time and offsets across DST", async () => {
      const originalTimeZone = process.env.TZ;
      process.env.TZ = "America/New_York";
      try {
        const source = await taskService.create({
          title: "DST monthly",
          recurrence: "monthly",
          dueDate: "2024-02-10T09:00:00-05:00",
          remindAt: "2024-02-10T08:00:00-05:00",
          deadline: "2024-02-10T11:00:00-05:00",
        });

        const completion = await taskService.complete(source.id);
        const march = await taskService.get(completion.completionDelta.createdOccurrences[0].id);
        expect(march).toMatchObject({
          dueDate: "2024-03-10T13:00:00.000Z",
          remindAt: "2024-03-10T12:00:00.000Z",
          deadline: "2024-03-10T15:00:00.000Z",
        });
      } finally {
        if (originalTimeZone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimeZone;
      }
    });

    it("persists one pending source and no generated occurrence after exact immediate reversal", async () => {
      const source = await taskService.create({
        title: "Daily dogfood",
        recurrence: "daily",
        dueDate: "2025-06-15T10:00:00.000Z",
      });

      const completion = await taskService.complete(source.id);
      expect(completion.completionDelta.createdOccurrences).toHaveLength(1);
      await taskService.undoCompletion(completion.completionDelta);

      const reloaded = new TaskService(storage, new TagService(storage));
      const tasks = await reloaded.list();
      expect(tasks).toEqual([
        expect.objectContaining({
          id: source.id,
          status: "pending",
          recurrenceSourceId: null,
        }),
      ]);
    });

    it("does not create next occurrence for non-recurring task", async () => {
      const task = await taskService.create({ title: "One-off task" });

      await taskService.complete(task.id);

      const pending = await taskService.list({ status: "pending" });
      expect(pending).toHaveLength(0);
    });

    it("creates next occurrence for weekly recurring task", async () => {
      const dueDate = new Date("2025-06-15T10:00:00.000Z");
      const task = await taskService.create({
        title: "Weekly review",
        recurrence: "weekly",
        dueDate: dueDate.toISOString(),
      });

      await taskService.complete(task.id);

      const tasks = await taskService.list({ status: "pending" });
      expect(tasks).toHaveLength(1);
      const nextDue = new Date(tasks[0].dueDate!);
      expect(nextDue.toISOString()).toBe("2025-06-22T10:00:00.000Z");
    });

    it("propagates estimatedMinutes, deadline, and isSomeday to next occurrence", async () => {
      const dueDate = "2025-06-15T10:00:00.000Z";
      // Deadline is 2 days after due date
      const deadline = "2025-06-17T10:00:00.000Z";
      const task = await taskService.create({
        title: "Recurring full",
        recurrence: "weekly",
        dueDate,
        estimatedMinutes: 45,
        deadline,
        isSomeday: true,
      });

      await taskService.complete(task.id);

      const tasks = await taskService.list({ status: "pending" });
      expect(tasks).toHaveLength(1);
      const next = tasks[0];
      expect(next.estimatedMinutes).toBe(45);
      expect(next.isSomeday).toBe(true);
      // Deadline should maintain the 2-day offset from dueDate
      expect(next.dueDate).toBe("2025-06-22T10:00:00.000Z");
      expect(next.deadline).toBe("2025-06-24T10:00:00.000Z");
    });

    it("keeps an overlapping tree completed when generated-occurrence sidecars diverge", async () => {
      const parent = await taskService.create({
        title: "Recurring parent",
        recurrence: "daily",
        dueDate: "2026-07-14T09:00:00.000Z",
        tags: ["exact"],
      });
      const child = await taskService.create({ title: "Child", parentId: parent.id });
      const receipt = await taskService.complete(parent.id);
      const occurrence = receipt.completionDelta.createdOccurrences[0];
      expect(occurrence.snapshot.tags.map((tag) => tag.name)).toEqual(["exact"]);
      storage.insertTaskComment({
        id: "concurrent-occurrence-comment",
        taskId: occurrence.id,
        content: "do not delete this edit",
        createdAt: "2026-07-14T10:00:00.000Z",
        updatedAt: "2026-07-14T10:00:00.000Z",
      });

      await expect(taskService.undoCompletion(receipt.completionDelta)).rejects.toThrow(
        ConflictError,
      );
      expect((await taskService.get(parent.id))?.status).toBe("completed");
      expect((await taskService.get(child.id))?.status).toBe("completed");
      expect(storage.getTaskComment("concurrent-occurrence-comment")).toBeDefined();

      storage.deleteTaskComment("concurrent-occurrence-comment");
      await taskService.undoCompletion(receipt.completionDelta);
      await taskService.undoCompletion(receipt.completionDelta);
      expect(await taskService.get(occurrence.id)).toBeNull();
      expect((await taskService.get(parent.id))?.status).toBe("pending");
      expect((await taskService.get(child.id))?.status).toBe("pending");
    });

    it("treats an independently absent generated occurrence as an idempotent undo step", async () => {
      const recurring = await taskService.create({
        title: "Recurring",
        recurrence: "daily",
        dueDate: "2026-07-14T09:00:00.000Z",
      });
      const receipt = await taskService.complete(recurring.id);
      const occurrenceId = receipt.completionDelta.createdOccurrences[0].id;
      storage.deleteTask(occurrenceId);

      await taskService.undoCompletion(receipt.completionDelta);
      expect((await taskService.get(recurring.id))?.status).toBe("pending");
    });
  });

  describe("delete", () => {
    it("removes the task and its tag associations", async () => {
      const task = await taskService.create({
        title: "Delete me",
        tags: ["temp"],
      });

      const result = await taskService.delete(task.id);
      expect(result.tasks.map((deleted) => deleted.id)).toEqual([task.id]);

      const fetched = await taskService.get(task.id);
      expect(fetched).toBeNull();

      // Tag itself should still exist (only junction rows deleted)
      const tags = await tagService.list();
      expect(tags).toHaveLength(1);
      expect(tags[0].name).toBe("temp");
    });

    it("returns false for missing task", async () => {
      const result = await taskService.delete("nonexistent");
      expect(result).toEqual({
        tasks: [],
        deleteDelta: {
          taskRows: [],
          tags: [],
          taskTags: [],
          comments: [],
          activity: [],
          relations: [],
          reminderOccurrences: [],
        },
      });
    });

    it("restores exact tree sidecars idempotently and resumes matching partial progress", async () => {
      const outside = await taskService.create({ title: "Outside" });
      const parent = await taskService.create({ title: "Parent", tags: ["owned"] });
      const child = await taskService.create({
        title: "Child",
        parentId: parent.id,
        tags: ["owned", "child"],
      });
      const comment = {
        id: "delete-comment",
        taskId: child.id,
        content: "preserve me",
        createdAt: "2026-07-14T00:00:00.000Z",
        updatedAt: "2026-07-14T00:00:01.000Z",
      };
      const activity = {
        id: "delete-activity",
        taskId: parent.id,
        action: "updated",
        field: "title",
        oldValue: "Old",
        newValue: "Parent",
        createdAt: "2026-07-14T00:00:02.000Z",
      };
      storage.insertTaskComment(comment);
      storage.insertTaskActivity(activity);
      await taskService.addRelation(outside.id, child.id);

      const receipt = await taskService.deleteMany([child.id, parent.id]);
      expect(receipt.deleteDelta.taskRows.map((row) => row.id)).toEqual([parent.id, child.id]);
      expect(receipt.deleteDelta.comments).toEqual([comment]);
      expect(receipt.deleteDelta.activity).toEqual([activity]);
      expect(receipt.deleteDelta.relations).toEqual([
        { taskId: outside.id, relatedTaskId: child.id, type: "blocks" },
      ]);
      expect(storage.getTaskComment(comment.id)).toBeUndefined();
      expect(storage.getTaskActivity(activity.id)).toBeUndefined();

      await taskService.undoDelete(receipt.deleteDelta);
      await taskService.undoDelete(receipt.deleteDelta);
      expect(storage.getTaskComment(comment.id)).toEqual(comment);
      expect(storage.getTaskActivity(activity.id)).toEqual(activity);
      expect(storage.listTaskRelations()).toEqual(receipt.deleteDelta.relations);
      expect((await taskService.get(child.id))?.tags.map((tag) => tag.name).sort()).toEqual([
        "child",
        "owned",
      ]);

      const second = await taskService.delete(parent.id);
      storage.insertTaskWithId(second.deleteDelta.taskRows[0]);
      await taskService.undoDelete(second.deleteDelta);
      expect(await taskService.get(child.id)).not.toBeNull();
      expect(storage.getTaskComment(comment.id)).toEqual(comment);
    });

    it("rolls back delete undo instead of overwriting a concurrent dependent record", async () => {
      const outside = await taskService.create({ title: "Outside" });
      const parent = await taskService.create({ title: "Parent" });
      const child = await taskService.create({ title: "Child", parentId: parent.id });
      const receipt = await taskService.delete(parent.id);

      storage.insertTaskWithId(receipt.deleteDelta.taskRows[0]);
      storage.insertTaskRelation({
        taskId: outside.id,
        relatedTaskId: parent.id,
        type: "blocks",
      });

      await expect(taskService.undoDelete(receipt.deleteDelta)).rejects.toThrow(ConflictError);
      expect(await taskService.get(child.id)).toBeNull();
      expect(storage.listTaskRelations()).toEqual([
        { taskId: outside.id, relatedTaskId: parent.id, type: "blocks" },
      ]);
    });
  });

  describe("full lifecycle", () => {
    it("create → read → update → complete → delete", async () => {
      // Create
      const task = await taskService.create({
        title: "Lifecycle task",
        priority: 3,
        tags: ["lifecycle"],
      });
      expect(task.status).toBe("pending");

      // Read
      const fetched = await taskService.get(task.id);
      expect(fetched!.title).toBe("Lifecycle task");
      expect(fetched!.tags).toHaveLength(1);

      // Update
      const updated = await taskService.update(task.id, {
        title: "Updated lifecycle task",
        priority: 1,
        tags: ["lifecycle", "updated"],
      });
      expect(updated.title).toBe("Updated lifecycle task");
      expect(updated.priority).toBe(1);
      expect(updated.tags).toHaveLength(2);

      // Complete
      const completed = await taskService.complete(task.id);
      expect(completed.status).toBe("completed");
      expect(completed.completedAt).not.toBeNull();

      // Delete
      const deleted = await taskService.delete(task.id);
      expect(deleted.tasks.map((value) => value.id)).toEqual([task.id]);

      const gone = await taskService.get(task.id);
      expect(gone).toBeNull();
    });
  });
});
