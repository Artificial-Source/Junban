import type { Database } from "sql.js";

export function assertSqliteHealth(sqlite: Database): void {
  const integrityResult = sqlite.exec("PRAGMA integrity_check");
  const integrityValue = integrityResult[0]?.values[0]?.[0];
  if (integrityValue !== "ok") {
    throw new Error("Persisted SQLite database failed integrity_check; refusing to overwrite it");
  }

  assertSqliteForeignKeys(sqlite);
}

export function assertSqliteForeignKeys(sqlite: Database): void {
  const fkResult = sqlite.exec("PRAGMA foreign_key_check");
  const fkRows = fkResult[0]?.values ?? [];
  if (fkRows.length > 0) {
    throw new Error(
      `Persisted SQLite database failed foreign_key_check (${fkRows.length} violation(s)); refusing to overwrite it`,
    );
  }
}
