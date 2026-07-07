import initSqlJs, { type Database } from "sql.js";
import sqlWasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { drizzle } from "drizzle-orm/sql-js";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "./schema.js";
import { assertSqliteHealth } from "./sqlite-health.js";

export function locateSqlJsFile(file: string): string {
  if (file.endsWith(".wasm")) {
    return sqlWasmUrl;
  }

  return file;
}

export async function createWebDb(existingData?: Uint8Array): Promise<{
  db: BaseSQLiteDatabase<"sync", void, typeof schema>;
  sqlite: Database;
}> {
  const SQL = await initSqlJs({
    locateFile: locateSqlJsFile,
  });
  const sqlite = existingData ? new SQL.Database(existingData) : new SQL.Database();
  sqlite.run("PRAGMA journal_mode = WAL");
  sqlite.run("PRAGMA foreign_keys = ON");
  assertSqliteHealth(sqlite);
  const db = drizzle(sqlite, { schema });
  return { db, sqlite };
}
