import path from "node:path";
import type { AppServices } from "../../bootstrap.js";
import {
  isMarkdownCapacityStorage,
  MARKDOWN_CAPACITY_MIGRATION_PROCEDURE,
  MARKDOWN_CAPACITY_STATUS_COMMAND,
} from "../../storage/markdown/capacity.js";

export interface StorageStatusOptions {
  json?: boolean;
}

export interface StorageStatusReport {
  mode: "markdown" | "sqlite";
  path: string;
  currentCount: number;
  ceiling: number | null;
  uncapped: boolean;
  overLimit: boolean;
  recognizedTaskFiles?: number;
  remainingFiles?: number;
  migration?: {
    command: typeof MARKDOWN_CAPACITY_STATUS_COMMAND;
    procedure: readonly string[];
  };
}

export function getStorageStatusReport(services: AppServices): StorageStatusReport {
  const configuredPath =
    services.env.STORAGE_MODE === "markdown" ? services.env.MARKDOWN_PATH : services.env.DB_PATH;
  if (isMarkdownCapacityStorage(services.storage)) {
    const capacity = services.storage.getCapacityInfo();
    return {
      mode: "markdown",
      path: path.resolve(configuredPath),
      currentCount: capacity.recognizedFiles,
      ceiling: capacity.ceiling,
      uncapped: false,
      overLimit: capacity.overLimit,
      recognizedTaskFiles: capacity.recognizedTaskFiles,
      remainingFiles: capacity.remainingFiles,
      migration: {
        command: MARKDOWN_CAPACITY_STATUS_COMMAND,
        procedure: MARKDOWN_CAPACITY_MIGRATION_PROCEDURE,
      },
    };
  }

  return {
    mode: "sqlite",
    path: configuredPath === ":memory:" ? configuredPath : path.resolve(configuredPath),
    currentCount: services.storage.listTasks().length,
    ceiling: null,
    uncapped: true,
    overLimit: false,
  };
}

export function reportStorageStatus(
  services: AppServices,
  options: StorageStatusOptions = {},
): void {
  const report = getStorageStatusReport(services);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`Storage mode: ${report.mode}`);
  console.log(`Storage path: ${report.path}`);
  if (report.uncapped) {
    console.log(`Current tasks: ${report.currentCount.toLocaleString("en-US")}`);
    console.log("Ceiling: uncapped (SQLite)");
    return;
  }

  console.log(`Recognized Junban files: ${report.currentCount.toLocaleString("en-US")}`);
  console.log(`Recognized task files: ${report.recognizedTaskFiles!.toLocaleString("en-US")}`);
  console.log(`Supported ceiling: ${report.ceiling!.toLocaleString("en-US")}`);
  console.log(`Status: ${report.overLimit ? "over limit — mutations disabled" : "supported"}`);
  console.log(
    `Remaining recognized-file capacity: ${report.remainingFiles!.toLocaleString("en-US")}`,
  );
  console.log("");
  console.log("Lossless Markdown to SQLite migration:");
  report.migration!.procedure.forEach((step, index) => console.log(`${index + 1}. ${step}`));
}
