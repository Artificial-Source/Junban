import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import * as schema from "../../src/db/schema.js";
import { MarkdownBackend } from "../../src/storage/markdown-backend.js";
import { SQLiteBackend } from "../../src/storage/sqlite-backend.js";
import { defineStorageContract } from "./storage-contract.js";

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../src/db/migrations",
);

defineStorageContract("SQLite", () => {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const db = drizzle(sqlite, { schema });
  migrate(db, { migrationsFolder });
  return {
    storage: new SQLiteBackend(db),
    cleanup: () => sqlite.close(),
  };
});

defineStorageContract(
  "Markdown",
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "junban-storage-contract-"));
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "junban-storage-contract-state-"));
    const previousXdgState = process.env.XDG_STATE_HOME;
    const previousLocalAppData = process.env.LOCALAPPDATA;
    process.env.XDG_STATE_HOME = state;
    process.env.LOCALAPPDATA = state;

    const storage = new MarkdownBackend(root, true, { caseInsensitivePaths: true });
    storage.initialize();
    return {
      storage,
      cleanup: () => {
        if (previousXdgState === undefined) delete process.env.XDG_STATE_HOME;
        else process.env.XDG_STATE_HOME = previousXdgState;
        if (previousLocalAppData === undefined) delete process.env.LOCALAPPDATA;
        else process.env.LOCALAPPDATA = previousLocalAppData;
        fs.rmSync(root, { recursive: true, force: true });
        fs.rmSync(state, { recursive: true, force: true });
      },
    };
  },
  // Private Markdown transactions fsync real files and can exceed Vitest's
  // generic 5 s default when the full suite saturates CI disk I/O.
  { testTimeout: 15_000 },
);
