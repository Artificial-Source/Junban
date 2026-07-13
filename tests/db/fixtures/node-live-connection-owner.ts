import fs from "node:fs";
import { closeDbConnection, getDb } from "../../../src/db/client.js";

const [dbPath, readyPath, shutdownPath] = process.argv.slice(2);
if (!dbPath || !readyPath) {
  throw new Error("Expected database and ready paths");
}

getDb(dbPath);
fs.writeFileSync(readyPath, `${process.pid}\n`, { mode: 0o600 });

let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    closeDbConnection();
  } finally {
    process.exit(0);
  }
};

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
setInterval(() => {
  if (shutdownPath && fs.existsSync(shutdownPath)) shutdown();
}, 20);
