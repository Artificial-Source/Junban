import fs from "node:fs";
import {
  restoreNodeMigrationBackup,
  type NodeRestorePhase,
} from "../../../src/db/migration-backup.js";

const [dbPath, backupPath, holdPhase, readyPath] = process.argv.slice(2);
if (!dbPath || !backupPath || !holdPhase || !readyPath) {
  throw new Error("Expected database, backup, hold phase, and ready paths");
}

restoreNodeMigrationBackup(dbPath, backupPath, {
  afterPhase: (phase) => {
    if (phase !== (holdPhase as NodeRestorePhase)) return;
    fs.writeFileSync(readyPath, `${process.pid}\n`, { mode: 0o600 });
    const signal = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(signal, 0, 0, 60_000);
    throw new Error(`restore owner fixture timed out while holding ${phase}`);
  },
});
