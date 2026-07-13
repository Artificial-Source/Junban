import { migrateMarkdownToSqlite } from "../../src/storage/markdown-to-sqlite-migration.js";

const [, , source, destination] = process.argv;
if (!source || !destination) throw new Error("Expected source and destination paths");

migrateMarkdownToSqlite({
  source,
  destination,
  onPhase: (phase) => {
    if (phase === "copied") process.exit(86);
  },
});
