import { MarkdownVaultCapacityError } from "../../core/errors.js";
import type { IStorage } from "../interface.js";
import type { MarkdownIndexes } from "./types.js";

/**
 * Supported ceiling for user-recognized Junban record files in one Markdown vault.
 * The bounded operation-receipt authority is reserved system metadata: it remains
 * validated, journaled, and disk-bounded, but cannot consume the final user slot
 * needed to dispatch a true deletion.
 *
 * A 20,000-task measurement used about 783 ms; 50,000 used about 1.95 seconds
 * and exceeds the evidence-calibrated 1,500 ms CI limit. The canonical gate uses
 * five samples and an exact 15,000/5,000 ratio below 4.0. Its calibration fixed a
 * formerly pipefail-masked baseline defect, not storage behavior. Capping user-
 * recognized files at 15,000 preserves the production safety and capacity contract.
 * SQLite has no equivalent ceiling.
 */
export const MARKDOWN_RECOGNIZED_FILE_CEILING = 15_000;

export const MARKDOWN_CAPACITY_EXEMPT_FILE_NAMES = new Set(["_operation_receipts.json"]);

export function isMarkdownCapacityExemptPath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/");
  return MARKDOWN_CAPACITY_EXEMPT_FILE_NAMES.has(normalized.slice(normalized.lastIndexOf("/") + 1));
}

export const MARKDOWN_CAPACITY_MIGRATION_COMMAND =
  "junban storage migrate --source <vault> --destination <new-sqlite-path>";

export const MARKDOWN_CAPACITY_MIGRATION_PROCEDURE = [
  "Stop other Junban processes and copy the entire Markdown vault to a separate backup location.",
  `Preview the uncapped full-record migration with: ${MARKDOWN_CAPACITY_MIGRATION_COMMAND} --dry-run`,
  `Migrate to an absent destination with: ${MARKDOWN_CAPACITY_MIGRATION_COMMAND}`,
  "Start Junban with STORAGE_MODE=sqlite and DB_PATH set to the published destination; retain the source backup until verification is complete.",
] as const;

export interface MarkdownVaultCapacityInfo {
  recognizedFiles: number;
  recognizedTaskFiles: number;
  ceiling: number;
  remainingFiles: number;
  overLimit: boolean;
  mutationsAllowed: boolean;
  migrationCommand: typeof MARKDOWN_CAPACITY_MIGRATION_COMMAND;
  migrationProcedure: readonly string[];
}

export interface MarkdownCapacityStorage {
  getCapacityInfo(): MarkdownVaultCapacityInfo;
  preflightRecognizedFileCapacity(additionalFiles: number): void;
  /** Exact authoritative-kind lookup used by composite write-set projections. */
  hasRecognizedFileKind?(kind: string): boolean;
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

export function countCapacityRecognizedFiles(idx: MarkdownIndexes): number {
  let count = 0;
  for (const [filePath] of idx.generationCache.files) {
    if (!isMarkdownCapacityExemptPath(filePath)) count += 1;
  }
  return count;
}

export function markdownCapacityInfo(
  idx: MarkdownIndexes,
  ceiling = MARKDOWN_RECOGNIZED_FILE_CEILING,
): MarkdownVaultCapacityInfo {
  const recognizedFiles = countCapacityRecognizedFiles(idx);
  const overLimit = recognizedFiles > ceiling;
  return {
    recognizedFiles,
    recognizedTaskFiles: countRecognizedTaskFiles(idx),
    ceiling,
    remainingFiles: Math.max(0, ceiling - recognizedFiles),
    overLimit,
    // Existing-path writes and deletions remain available even when over-limit.
    mutationsAllowed: true,
    migrationCommand: MARKDOWN_CAPACITY_MIGRATION_COMMAND,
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
  if (additionalFiles > 0 && projectedRecognizedFiles > ceiling) {
    throw new MarkdownVaultCapacityError(recognizedFiles, ceiling, projectedRecognizedFiles);
  }
}
