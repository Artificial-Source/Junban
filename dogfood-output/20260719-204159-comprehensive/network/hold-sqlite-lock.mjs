import fs from "node:fs";
import Database from "better-sqlite3";

const dbPath = process.env.DB_PATH;
const readyPath = process.env.LOCK_READY;
const holdMs = Number(process.env.LOCK_HOLD_MS ?? 15000);
if (!dbPath || !readyPath) throw new Error("DB_PATH and LOCK_READY are required");

const db = new Database(dbPath);
db.pragma("busy_timeout = 1000");
db.exec("BEGIN EXCLUSIVE");
fs.writeFileSync(readyPath, "ready\n", { mode: 0o600 });
setTimeout(() => {
  db.exec("COMMIT");
  db.close();
}, holdMs);
