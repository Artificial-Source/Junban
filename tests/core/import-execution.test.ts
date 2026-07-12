import { describe, expect, it, vi } from "vitest";
import { importTasksWithRollback } from "../../src/core/import-execution.js";
import type { ImportedTask } from "../../src/core/import.js";
import { createTestServices } from "../integration/helpers.js";

function makeImportedTask(overrides: Partial<ImportedTask> = {}): ImportedTask {
  return {
    title: "Imported task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    projectName: null,
    tagNames: [],
    recurrence: null,
    ...overrides,
  };
}

describe("importTasksWithRollback", () => {
  it("imports tasks, shared projects, tags, and completion in one commit", async () => {
    const { storage, eventBus } = createTestServices();
    const result = await importTasksWithRollback({ storage, eventBus }, [
      makeImportedTask({ projectName: "Work", tagNames: ["Urgent"] }),
      makeImportedTask({ title: "Done", status: "completed", projectName: "Work" }),
    ]);

    expect(result).toEqual({ imported: 2, errors: [] });
    expect(storage.listProjects()).toHaveLength(1);
    expect(storage.listTags()).toEqual([expect.objectContaining({ name: "urgent" })]);
    expect(
      storage
        .listTasks()
        .map((task) => task.status)
        .sort(),
    ).toEqual(["completed", "pending"]);
  });

  it("rejects malformed imported rows before creating anything", async () => {
    const { storage } = createTestServices();
    const result = await importTasksWithRollback({ storage }, [
      { ...makeImportedTask(), priority: 99 } as ImportedTask,
    ]);

    expect(result.imported).toBe(0);
    expect(result.errors[0]).toContain("Import validation failed");
    expect(storage.listTasks()).toHaveLength(0);
  });

  it("rolls back all rows and emits no success events when a later write fails", async () => {
    const { storage, eventBus } = createTestServices();
    const originalInsert = storage.insertTask.bind(storage);
    let inserts = 0;
    vi.spyOn(storage, "insertTask").mockImplementation((task) => {
      inserts += 1;
      if (inserts === 2) throw new Error("write failed");
      return originalInsert(task);
    });
    const created = vi.fn();
    eventBus.on("task:create", created);

    const result = await importTasksWithRollback({ storage, eventBus }, [
      makeImportedTask({ title: "First", projectName: "Work", tagNames: ["created"] }),
      makeImportedTask({ title: "Second", projectName: "Work", tagNames: ["fail"] }),
    ]);

    expect(result).toEqual({
      imported: 0,
      errors: [expect.stringContaining("Import aborted and rolled back: write failed")],
    });
    expect(storage.listTasks()).toHaveLength(0);
    expect(storage.listProjects()).toHaveLength(0);
    expect(storage.listTags()).toHaveLength(0);
    expect(created).not.toHaveBeenCalled();
  });
});
