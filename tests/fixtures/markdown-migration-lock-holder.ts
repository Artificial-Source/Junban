import fs from "node:fs";
import { migrateMarkdownToSqlite } from "../../src/storage/markdown-to-sqlite-migration.js";
import { setDefaultLogLevel } from "../../src/utils/logger.js";

setDefaultLogLevel("error");
const [, , source, destination, readyPath, releasePath, privateValue] = process.argv;
if (!source || !destination || !readyPath || !releasePath || !privateValue) {
  throw new Error("Expected source, destination, ready, release, and private mode values");
}

const waitState = new Int32Array(new SharedArrayBuffer(4));
migrateMarkdownToSqlite({
  source,
  destination,
  sourcePrivateFiles: privateValue === "true",
  onPhase: (phase) => {
    if (phase !== "source-reverified") return;
    fs.writeFileSync(readyPath, "locked", { mode: 0o600 });
    while (!fs.existsSync(releasePath)) Atomics.wait(waitState, 0, 0, 10);
  },
});
