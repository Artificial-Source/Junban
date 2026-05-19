import { readFile, writeFile } from "node:fs/promises";
import type { AppServices } from "../../bootstrap.js";
import { APP_VERSION } from "../../config/defaults.js";
import { ValidationError } from "../../core/errors.js";
import { exportCSV, exportJSON, exportMarkdown, type ExportData } from "../../core/export.js";
import {
  importTasksWithRollback,
  type ImportExecutionServices,
} from "../../core/import-execution.js";
import {
  parseImport,
  type ImportFormat,
  type ImportPreview,
  type ImportResult,
} from "../../core/import.js";

type ExportFormat = "json" | "csv" | "markdown";
type ImportCliFormat = "auto" | ImportFormat;

interface ExportOptions {
  format?: string;
  output?: string;
}

interface ImportOptions {
  file?: string;
  format?: string;
  apply?: boolean;
  json?: boolean;
}

interface ImportSummary {
  tasks: number;
  projects: number;
  tags: number;
  warnings: number;
}

const EXPORT_FORMATS: ExportFormat[] = ["json", "csv", "markdown"];
const IMPORT_FORMATS: ImportCliFormat[] = ["auto", "junban-json", "todoist-json", "markdown"];

export async function exportData(
  services: AppServices,
  options: ExportOptions = {},
): Promise<void> {
  const format = parseExportFormat(options.format ?? "json");
  const tasks = await services.taskService.list();
  const projects = await services.projectService.list();
  const tags = await services.tagService.list();

  const data: ExportData = {
    tasks,
    projects,
    tags,
    exportedAt: new Date().toISOString(),
    version: APP_VERSION,
  };

  const content = renderExport(data, format);
  if (!options.output) {
    console.log(content);
    return;
  }

  await writeFile(options.output, content, "utf8");
  console.log(
    `Exported ${tasks.length} task${tasks.length === 1 ? "" : "s"} to ${options.output} (${format}).`,
  );
}

export async function importData(
  pathArg: string | undefined,
  services: AppServices,
  options: ImportOptions = {},
): Promise<void> {
  const source = resolveImportSource(pathArg, options.file);
  const format = parseImportFormat(options.format ?? "auto");
  const content = await readFile(source, "utf8");
  const preview = parseImport(content, format);

  if (!options.apply) {
    outputImportPreview(source, preview, options);
    return;
  }

  if (preview.tasks.length === 0 && preview.warnings.length > 0) {
    outputImportResult(source, preview, { imported: 0, errors: preview.warnings }, options);
    process.exitCode = 1;
    return;
  }

  const result = await importTasksWithRollback(
    createImportExecutionServices(services),
    preview.tasks,
  );
  outputImportResult(source, preview, result, options);
  if (result.errors.length > 0) {
    process.exitCode = 1;
  }
}

export function createImportExecutionServices(services: AppServices): ImportExecutionServices {
  return {
    taskService: {
      create: (input) => services.taskService.create(input),
      complete: (id) => services.taskService.complete(id),
      delete: (id) => services.taskService.delete(id),
    },
    projectService: {
      getByName: (name) => services.projectService.getByName(name),
      create: (name) => services.projectService.create(name),
      delete: (id) => services.projectService.delete(id),
    },
    transaction: services.storage.supportsTransactionalRollback
      ? (operation) => services.storage.transaction(operation)
      : undefined,
  };
}

function renderExport(data: ExportData, format: ExportFormat): string {
  switch (format) {
    case "json":
      return exportJSON(data);
    case "csv":
      return exportCSV(data.tasks);
    case "markdown":
      return exportMarkdown(data.tasks);
  }
}

function parseExportFormat(value: string): ExportFormat {
  const normalized = value.trim().toLowerCase();
  if (EXPORT_FORMATS.includes(normalized as ExportFormat)) {
    return normalized as ExportFormat;
  }

  throw new ValidationError("Export format must be json, csv, or markdown.");
}

function parseImportFormat(value: string): ImportFormat | undefined {
  const normalized = value.trim().toLowerCase();
  if (!IMPORT_FORMATS.includes(normalized as ImportCliFormat)) {
    throw new ValidationError(
      "Import format must be auto, junban-json, todoist-json, or markdown.",
    );
  }

  return normalized === "auto" ? undefined : (normalized as ImportFormat);
}

function resolveImportSource(pathArg: string | undefined, fileOption: string | undefined): string {
  if (pathArg && fileOption) {
    throw new ValidationError("Use either a positional import path or --file, not both.");
  }

  const source = fileOption ?? pathArg;
  if (!source?.trim()) {
    throw new ValidationError("Import requires a file path. Pass import <path> or --file <path>.");
  }

  return source;
}

function summarizePreview(preview: ImportPreview): ImportSummary {
  return {
    tasks: preview.tasks.length,
    projects: preview.projects.length,
    tags: preview.tags.length,
    warnings: preview.warnings.length,
  };
}

function outputImportPreview(source: string, preview: ImportPreview, options: ImportOptions): void {
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          success: true,
          mode: "preview",
          apply: false,
          source,
          format: preview.format,
          summary: summarizePreview(preview),
          tasks: preview.tasks,
          projects: preview.projects,
          tags: preview.tags,
          warnings: preview.warnings,
          note: "Preview only; no changes written. Re-run with --apply to import.",
        },
        null,
        2,
      ),
    );
    return;
  }

  const lines = [
    `Import preview (${preview.format})`,
    `Source: ${source}`,
    `Tasks: ${preview.tasks.length}`,
    `Projects: ${formatNameList(preview.projects)}`,
    `Tags: ${formatNameList(preview.tags)}`,
  ];

  if (preview.warnings.length > 0) {
    lines.push("Warnings:", ...preview.warnings.map((warning) => `- ${warning}`));
  }

  lines.push("Preview only; no changes written. Re-run with --apply to import.");
  console.log(lines.join("\n"));
}

function outputImportResult(
  source: string,
  preview: ImportPreview,
  result: ImportResult,
  options: ImportOptions,
): void {
  const success = result.errors.length === 0;
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          success,
          mode: "apply",
          apply: true,
          source,
          format: preview.format,
          imported: result.imported,
          errors: result.errors,
          summary: summarizePreview(preview),
          warnings: preview.warnings,
        },
        null,
        2,
      ),
    );
    return;
  }

  const lines = [
    success
      ? `Imported ${result.imported} task${result.imported === 1 ? "" : "s"}.`
      : "Import failed.",
    `Source: ${source}`,
    `Format: ${preview.format}`,
  ];

  if (preview.warnings.length > 0) {
    lines.push("Warnings:", ...preview.warnings.map((warning) => `- ${warning}`));
  }

  if (result.errors.length > 0) {
    lines.push("Errors:", ...result.errors.map((error) => `- ${error}`));
  }

  console.log(lines.join("\n"));
}

function formatNameList(names: string[]): string {
  return names.length > 0 ? names.join(", ") : "none";
}
