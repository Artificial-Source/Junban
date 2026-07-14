import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..");
const migrations = join(root, "src", "db", "migrations");
const meta = join(migrations, "meta");
const journal = JSON.parse(readFileSync(join(meta, "_journal.json"), "utf8"));
const ids = new Set();
let previous = "00000000-0000-0000-0000-000000000000";

for (const [position, entry] of journal.entries.entries()) {
  if (entry.idx !== position) throw new Error(`Migration journal index ${entry.idx} is out of order`);
  const sqlName = `${String(entry.idx).padStart(4, "0")}_${entry.tag.replace(/^\d{4}_/, "")}.sql`;
  if (!readdirSync(migrations).includes(sqlName)) {
    throw new Error(`Migration journal entry ${entry.idx} has no matching ${sqlName}`);
  }
  const snapshotPath = join(meta, `${String(entry.idx).padStart(4, "0")}_snapshot.json`);
  const snapshot = JSON.parse(readFileSync(snapshotPath, "utf8"));
  if (snapshot.prevId !== previous) {
    throw new Error(`Snapshot ${entry.idx} does not continue the previous snapshot ID`);
  }
  if (ids.has(snapshot.id)) throw new Error(`Snapshot ID ${snapshot.id} is duplicated`);
  ids.add(snapshot.id);
  previous = snapshot.id;
}

const workspace = mkdtempSync(join(tmpdir(), "junban-drizzle-check-"));
try {
  const out = join(workspace, "migrations");
  cpSync(migrations, out, { recursive: true });
  const before = new Set(readdirSync(out));
  const command = process.platform === "win32" ? "pnpm.cmd" : "pnpm";
  const result = spawnSync(
    command,
    [
      "exec",
      "drizzle-kit",
      "generate",
      "--schema",
      join(root, "src", "db", "schema.ts"),
      "--out",
      out,
      "--dialect",
      "sqlite",
    ],
    { cwd: root, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`drizzle-kit rejected the migration chain:\n${result.stdout}${result.stderr}`);
  }
  const after = readdirSync(out);
  const generated = after.filter((name) => !before.has(name));
  if (generated.length > 0) {
    throw new Error(`Latest snapshot differs from schema; generated: ${generated.join(", ")}`);
  }
  console.log("Drizzle migration chain is valid and matches the latest schema.");
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
