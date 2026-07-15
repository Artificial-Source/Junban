import path from "node:path";
import { drizzle } from "drizzle-orm/sql-js";
import initSqlJs from "sql.js";
import { beforeAll, describe, expect, it } from "vitest";
import { locateSqlJsFile } from "../../src/db/client-web.js";
import { runWebMigrations } from "../../src/db/migrate-web.js";
import * as schema from "../../src/db/schema.js";
import { ProjectService } from "../../src/core/projects.js";
import { EventBus } from "../../src/core/event-bus.js";
import { TagService } from "../../src/core/tags.js";
import { TaskService } from "../../src/core/tasks.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import { createApplicationOperations } from "../../src/application/operations.js";
import { generateOperationIdentity } from "../../src/utils/ids.js";

let SQL: Awaited<ReturnType<typeof initSqlJs>>;

beforeAll(async () => {
  SQL = await initSqlJs({
    locateFile: (file) => path.join(process.cwd(), "node_modules/sql.js/dist", file),
  });
});

describe("locateSqlJsFile", () => {
  it("uses the bundled Vite asset URL for sql.js wasm", () => {
    const url = locateSqlJsFile("sql-wasm.wasm");

    expect(url).toContain("sql-wasm");
    expect(url).toContain(".wasm");
    expect(url).not.toMatch(/^\/sql-wasm\//);
  });

  it("leaves non-wasm sql.js files unchanged", () => {
    expect(locateSqlJsFile("sql-wasm.js")).toBe("sql-wasm.js");
  });
});

describe("sql.js mutation result normalization", () => {
  it("reports rows changed for web storage mutations", async () => {
    const sqlite = new SQL.Database();
    try {
      runWebMigrations(sqlite);
      const db = drizzle(sqlite, { schema });
      const storage = new SQLiteBackend(db, {
        getRowsModified: () => sqlite.getRowsModified(),
      });
      const projects = new ProjectService(storage);

      const project = await projects.create("Web Project");
      const updated = await projects.update(project.id, { name: "Renamed Web Project" });
      const deleted = await projects.delete(project.id);

      expect(updated?.name).toBe("Renamed Web Project");
      expect(deleted).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it("chunks 32,768-task completion hydration below sql.js variable limits", async () => {
    const sqlite = new SQL.Database();
    try {
      runWebMigrations(sqlite);
      const db = drizzle(sqlite, { schema });
      const storage = new SQLiteBackend(db, {
        getRowsModified: () => sqlite.getRowsModified(),
      });
      const tasks = new TaskService(storage, new TagService(storage), new EventBus());
      const first = await tasks.create({ title: "Large web population target" });
      const base = storage.getTask(first.id)[0]!;
      storage.runInTransaction(() => {
        for (let index = 1; index < 32_768; index += 1) {
          storage.insertTask({
            ...base,
            id: `web-population-${String(index).padStart(5, "0")}`,
            title: `Web population ${index}`,
            createdAt: "2026-07-14T00:00:00.000Z",
            updatedAt: "2026-07-14T00:00:00.000Z",
          });
        }
      });

      const receipt = await tasks.complete(first.id);

      expect(receipt.completionDelta.changedTasks).toHaveLength(1);
      expect(storage.listTasks()).toHaveLength(32_768);
      expect(storage.getTask(first.id)[0].status).toBe("completed");
    } finally {
      sqlite.close();
    }
  }, 60_000);

  it("round-trips legacy persisted tags through sql.js update, recurrence, and delete receipts", async () => {
    const sqlite = new SQL.Database();
    try {
      runWebMigrations(sqlite);
      const db = drizzle(sqlite, { schema });
      const storage = new SQLiteBackend(db, {
        getRowsModified: () => sqlite.getRowsModified(),
      });
      const eventBus = new EventBus();
      const tasks = new TaskService(storage, new TagService(storage), eventBus);
      const source = await tasks.create({
        title: "Legacy web tags",
        recurrence: "daily",
        dueDate: "2099-07-14T09:00:00.000Z",
      });
      const tags = Array.from({ length: 101 }, (_, index) => ({
        id: `web-legacy-tag-${index}`,
        name: index === 0 ? "w".repeat(101) : `web-legacy-${index}`,
        color: "#6b7280",
      }));
      storage.runInTransaction(() => {
        for (const tag of tags) storage.insertTag(tag);
        storage.insertManyTaskTags(tags.map((tag) => ({ taskId: source.id, tagId: tag.id })));
      });
      const operations = createApplicationOperations({
        taskService: tasks,
        storage,
        eventBus,
      } as never);

      const update = await operations.tasks.update(source.id, { title: "Updated web legacy" });
      await operations.tasks.undoUpdate({ delta: update.updateDelta });
      const completion = await operations.tasks.complete(source.id);
      const occurrenceId = completion.completionDelta.createdOccurrences[0]!.id;
      expect((await tasks.get(occurrenceId))!.tags).toHaveLength(101);
      expect((await tasks.get(occurrenceId))!.tags.map((tag) => tag.id).sort()).toEqual(
        tags.map((tag) => tag.id).sort(),
      );
      await operations.tasks.undoCompletion({ delta: completion.completionDelta });
      const deletion = await operations.tasks.delete(source.id);
      await operations.tasks.undoDelete({ delta: deletion.deleteDelta });

      expect((await tasks.get(source.id))!.tags).toHaveLength(101);
      expect((await tasks.get(source.id))!.tags[0]!.name.length).toBeGreaterThan(100);
    } finally {
      sqlite.close();
    }
  });

  it("restores and replays cyclic hierarchy delete undo through sql.js", async () => {
    const sqlite = new SQL.Database();
    try {
      runWebMigrations(sqlite);
      const db = drizzle(sqlite, { schema });
      const storage = new SQLiteBackend(db, {
        getRowsModified: () => sqlite.getRowsModified(),
      });
      const eventBus = new EventBus();
      const tasks = new TaskService(storage, new TagService(storage), eventBus);
      const cycle = [];
      for (let index = 0; index < 6; index += 1) {
        cycle.push(await tasks.create({ title: `Web cycle ${index}` }));
      }
      for (let index = 0; index < cycle.length; index += 1) {
        await tasks.update(cycle[index]!.id, {
          parentId: cycle[(index + 1) % cycle.length]!.id,
        });
      }
      const operations = createApplicationOperations({
        taskService: tasks,
        storage,
        eventBus,
      } as never);
      const deletion = await operations.tasks.delete(cycle[0]!.id, {
        idempotencyKey: generateOperationIdentity(),
      });
      const undoIdentity = generateOperationIdentity();
      const restored = await operations.tasks.undoDelete(
        { delta: deletion.deleteDelta },
        { idempotencyKey: undoIdentity },
      );
      const replay = await operations.tasks.undoDelete(
        { delta: deletion.deleteDelta },
        { idempotencyKey: undoIdentity },
      );

      expect(replay).toEqual(restored);
      expect(
        storage
          .listTasks()
          .map((task) => task.parentId)
          .filter(Boolean),
      ).toHaveLength(6);
    } finally {
      sqlite.close();
    }
  });

  it("restores exact delete sidecars transactionally through sql.js", async () => {
    const sqlite = new SQL.Database();
    try {
      runWebMigrations(sqlite);
      const db = drizzle(sqlite, { schema });
      const storage = new SQLiteBackend(db, {
        getRowsModified: () => sqlite.getRowsModified(),
      });
      const tasks = new TaskService(storage, new TagService(storage), new EventBus());
      const parent = await tasks.create({ title: "Web parent", tags: ["web"] });
      const child = await tasks.create({ title: "Web child", parentId: parent.id });
      storage.insertTaskComment({
        id: "web-comment",
        taskId: child.id,
        content: "Exact",
        createdAt: "2026-07-14T00:00:00.000Z",
        updatedAt: "2026-07-14T00:00:00.000Z",
      });

      const receipt = await tasks.delete(parent.id);
      await tasks.undoDelete(receipt.deleteDelta);
      await tasks.undoDelete(receipt.deleteDelta);

      expect(await tasks.get(child.id)).not.toBeNull();
      expect(storage.getTaskComment("web-comment")).toEqual(receipt.deleteDelta.comments[0]);
    } finally {
      sqlite.close();
    }
  });
});
