import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { importTasksWithRollback } from "../../src/core/import-execution.js";
import type { ImportedTask } from "../../src/core/import.js";
import { createTestServices } from "../integration/helpers.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import {
  MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
  MarkdownVaultCapacityError,
} from "../../src/core/errors.js";
import { operationErrorEnvelope } from "../../src/api/operation-error.js";
import { EventBus } from "../../src/core/event-bus.js";
import { SeparateMarkdownCapacityError } from "../fixtures/separate-capacity-error.js";

const temporaryPaths: string[] = [];

afterEach(() => {
  for (const temporaryPath of temporaryPaths.splice(0)) {
    fs.rmSync(temporaryPath, { recursive: true, force: true });
  }
  vi.unstubAllEnvs();
});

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

  it("preflights projected Markdown size atomically and emits no events on rejection", async () => {
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), "junban-import-capacity-"));
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "junban-import-capacity-state-"));
    temporaryPaths.push(vault, state);
    vi.stubEnv("XDG_STATE_HOME", state);
    vi.stubEnv("LOCALAPPDATA", state);
    const storage = new MarkdownBackend(vault, true, { recognizedFileCeilingForTests: 1 });
    storage.initialize();
    const eventBus = new EventBus();
    const created = vi.fn();
    eventBus.on("task:create", created);

    await expect(
      importTasksWithRollback({ storage, eventBus }, [
        makeImportedTask({ title: "First" }),
        makeImportedTask({ title: "Second" }),
      ]),
    ).rejects.toMatchObject({
      code: MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
      recognizedFiles: 0,
      ceiling: 1,
      projectedRecognizedFiles: 2,
    } satisfies Partial<MarkdownVaultCapacityError>);

    expect(storage.listTasks()).toEqual([]);
    expect(fs.readdirSync(path.join(vault, "inbox"))).toEqual([]);
    expect(created).not.toHaveBeenCalled();
  });

  it("projects exact unique import paths for shared projects and an existing empty tag aggregate", async () => {
    const vault = fs.mkdtempSync(path.join(os.tmpdir(), "junban-import-unique-capacity-"));
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "junban-import-unique-capacity-state-"));
    temporaryPaths.push(vault, state);
    vi.stubEnv("XDG_STATE_HOME", state);
    vi.stubEnv("LOCALAPPDATA", state);
    const seed = new MarkdownBackend(vault);
    seed.initialize();
    fs.writeFileSync(path.join(vault, "_tags.yaml"), "[]\n", { mode: 0o600 });

    const storage = new MarkdownBackend(vault, true, { recognizedFileCeilingForTests: 4 });
    storage.initialize();
    const result = await importTasksWithRollback({ storage }, [
      makeImportedTask({ title: "First", projectName: "Shared", tagNames: ["new-tag"] }),
      makeImportedTask({ title: "Second", projectName: "Shared", tagNames: ["NEW-TAG"] }),
    ]);

    expect(result).toEqual({ imported: 2, errors: [] });
    const reloaded = new MarkdownBackend(vault);
    reloaded.initialize();
    expect(reloaded.listTasks()).toHaveLength(2);
    expect(reloaded.listProjects()).toHaveLength(1);
    expect(reloaded.listTags()).toHaveLength(1);
    expect(reloaded.getCapacityInfo().recognizedFiles).toBe(4);
  });

  it("recognizes a separate-module capacity failure structurally and preserves canonical 409", async () => {
    const separateModuleError = new SeparateMarkdownCapacityError("separate module capacity");
    expect(separateModuleError).not.toBeInstanceOf(MarkdownVaultCapacityError);
    const storage = {
      runInTransaction: () => {
        throw separateModuleError;
      },
    } as never;

    let thrown: unknown;
    try {
      await importTasksWithRollback({ storage }, [makeImportedTask()]);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBe(separateModuleError);
    expect(operationErrorEnvelope(thrown)).toEqual({
      status: 409,
      body: {
        error: "separate module capacity",
        code: MARKDOWN_VAULT_CAPACITY_ERROR_CODE,
      },
    });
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
