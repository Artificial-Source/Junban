import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { MarkdownBackend } from "../../../src/storage/markdown-backend.js";
import {
  beginMarkdownTransaction,
  ensureMarkdownTransactionVaultRoot,
  journalMarkdownPath,
} from "../../../src/storage/markdown/recovery.js";
import type { TaskRow } from "../../../src/storage/interface.js";
import { canonicalizeMarkdownVaultPath } from "../../../src/storage/markdown/vault-path.js";
import { setDefaultLogLevel } from "../../../src/utils/logger.js";

setDefaultLogLevel("error");

const NOW = "2026-07-12T12:00:00.000Z";

function task(id: string, title: string): TaskRow {
  return {
    id,
    title,
    description: "crash recovery fixture",
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    recurrenceSourceId: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const [vaultPath, operation, privateValue] = process.argv.slice(2);
if (!vaultPath || !operation) throw new Error("expected vault path and crash operation");
const privateFiles = privateValue !== "false";

if (operation === "absent-create") {
  const transaction = beginMarkdownTransaction(
    canonicalizeMarkdownVaultPath(vaultPath),
    privateFiles,
  );
  ensureMarkdownTransactionVaultRoot(transaction, privateFiles);
  process.exit(86);
}

const storage = new MarkdownBackend(vaultPath);
storage.initialize();

if (operation === "symlink") {
  const linkPath = path.join(vaultPath, "crash-symlink");
  const transaction = beginMarkdownTransaction(canonicalizeMarkdownVaultPath(vaultPath), true);
  journalMarkdownPath(transaction, linkPath);
  fs.unlinkSync(linkPath);
  process.exit(86);
}

storage.runInTransaction(() => {
  switch (operation) {
    case "create":
      storage.insertTask(task("crash-created", "Crash created"));
      break;
    case "update":
      storage.updateTask("crash-target", { priority: 3, updatedAt: NOW });
      break;
    case "delete":
      storage.deleteTask("crash-target");
      break;
    case "rename":
      storage.updateTask("crash-target", { title: "Crash renamed", updatedAt: NOW });
      break;
    case "metadata":
      storage.setAppSetting("crash-key", "partial");
      break;
    case "rmdir":
      storage.deleteProject("crash-project");
      break;
    default:
      throw new Error(`unsupported crash operation ${operation}`);
  }

  // Model a crash inside atomic replacement cleanup: transaction-owned temp/
  // prior-content siblings are journaled before creation, so startup must remove
  // a surviving artifact without scanning or copying unrelated vault files.
  const stateHome =
    process.platform === "win32" ? process.env.LOCALAPPDATA! : process.env.XDG_STATE_HOME!;
  const vaultId = createHash("sha256")
    .update(canonicalizeMarkdownVaultPath(vaultPath).identityPath)
    .digest("hex");
  const vaultState = path.join(stateHome, "junban", "markdown-recovery", vaultId);
  const transactionName = fs
    .readdirSync(vaultState)
    .find((name) => name.startsWith("transaction-"))!;
  const entriesPath = path.join(vaultState, transactionName, "entries");
  const artifactEntry = fs
    .readdirSync(entriesPath)
    .filter((name) => name.endsWith(".json"))
    .map(
      (name) =>
        JSON.parse(fs.readFileSync(path.join(entriesPath, name), "utf-8")) as {
          originalType: string;
          relativePath: string;
        },
    )
    .find(
      (entry) =>
        entry.originalType === "missing" &&
        (entry.relativePath.includes(".junban-tmp-") ||
          entry.relativePath.includes(".junban-old-")),
    );
  if (!artifactEntry && operation !== "delete" && operation !== "rmdir") {
    throw new Error("crash fixture found no transaction-owned artifact entry");
  }
  if (!artifactEntry) process.exit(86);
  const artifactPath = path.resolve(vaultPath, ...artifactEntry.relativePath.split("/"));
  fs.writeFileSync(artifactPath, "interrupted atomic replacement artifact");
  process.exit(86);
});
