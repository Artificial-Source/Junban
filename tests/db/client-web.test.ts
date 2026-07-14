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
