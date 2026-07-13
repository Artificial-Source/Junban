import { MarkdownVaultCapacityError } from "../../core/errors.js";
import type { IStorage } from "../interface.js";
import type { MarkdownIndexes } from "./types.js";

/**
 * Supported ceiling for every recognized Junban record file in one Markdown vault.
 *
 * A 20,000-task measurement used about 783 ms of the 1,000 ms locked-mutation
 * budget. Capping all recognized files at 15,000 reserves at least 25% of that
 * measured scan population for project, chat, task-metadata, and aggregate files,
 * plus substantially more timing headroom. SQLite has no equivalent ceiling.
 */
export const MARKDOWN_RECOGNIZED_FILE_CEILING = 15_000;

export const MARKDOWN_CAPACITY_STATUS_COMMAND = "junban storage status";

export const MARKDOWN_CAPACITY_MIGRATION_PROCEDURE = [
  "Stop other Junban processes and copy the entire Markdown vault to a separate backup location.",
  "While still in Markdown mode, open Settings > Data and export Junban JSON; over-limit vault reads and exports remain enabled.",
  "Keep the vault backup and exported JSON, set STORAGE_MODE=sqlite and DB_PATH to a new database path, then restart Junban.",
  "Import the exported JSON in Settings > Data, verify task/project/tag counts and representative records, and retain the backup until verification is complete.",
] as const;

export interface MarkdownVaultCapacityInfo {
  recognizedFiles: number;
  recognizedTaskFiles: number;
  ceiling: number;
  remainingFiles: number;
  overLimit: boolean;
  mutationsAllowed: boolean;
  statusCommand: typeof MARKDOWN_CAPACITY_STATUS_COMMAND;
  migrationProcedure: readonly string[];
}

export interface MarkdownCapacityStorage {
  getCapacityInfo(): MarkdownVaultCapacityInfo;
  preflightRecognizedFileCapacity(additionalFiles: number): void;
}

export function isMarkdownCapacityStorage(
  storage: IStorage,
): storage is IStorage & MarkdownCapacityStorage {
  const candidate = storage as Partial<MarkdownCapacityStorage>;
  return (
    typeof candidate.getCapacityInfo === "function" &&
    typeof candidate.preflightRecognizedFileCapacity === "function"
  );
}

export function countRecognizedTaskFiles(idx: MarkdownIndexes): number {
  let count = 0;
  for (const entry of idx.generationCache.files.values()) {
    if (entry.kind === "task") count += 1;
  }
  return count;
}

export function markdownCapacityInfo(
  idx: MarkdownIndexes,
  ceiling = MARKDOWN_RECOGNIZED_FILE_CEILING,
): MarkdownVaultCapacityInfo {
  const recognizedFiles = idx.generationCache.files.size;
  const overLimit = recognizedFiles > ceiling;
  return {
    recognizedFiles,
    recognizedTaskFiles: countRecognizedTaskFiles(idx),
    ceiling,
    remainingFiles: Math.max(0, ceiling - recognizedFiles),
    overLimit,
    mutationsAllowed: !overLimit,
    statusCommand: MARKDOWN_CAPACITY_STATUS_COMMAND,
    migrationProcedure: MARKDOWN_CAPACITY_MIGRATION_PROCEDURE,
  };
}

export function assertMarkdownCapacity(
  recognizedFiles: number,
  ceiling: number,
  additionalFiles = 0,
): void {
  if (!Number.isSafeInteger(additionalFiles) || additionalFiles < 0) {
    throw new TypeError("additional recognized Markdown files must be a non-negative integer");
  }
  const projectedRecognizedFiles = recognizedFiles + additionalFiles;
  if (recognizedFiles > ceiling || projectedRecognizedFiles > ceiling) {
    throw new MarkdownVaultCapacityError(recognizedFiles, ceiling, projectedRecognizedFiles);
  }
}
