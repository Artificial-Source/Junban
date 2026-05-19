import { setDefaultLogLevel, type LogLevel } from "../utils/logger.js";

export interface CliRuntimeOptions {
  profile?: "daily" | "dev";
  dbPath?: string;
  storageMode?: "sqlite" | "markdown";
  markdownPath?: string;
  logLevel?: LogLevel;
}

export function applyRuntimeOptions(options: CliRuntimeOptions = {}): void {
  if (options.profile) {
    process.env.JUNBAN_PROFILE = options.profile;
  }

  if (options.dbPath) {
    process.env.DB_PATH = options.dbPath;
  }

  if (options.storageMode) {
    process.env.STORAGE_MODE = options.storageMode;
  }

  if (options.markdownPath) {
    process.env.MARKDOWN_PATH = options.markdownPath;
  }

  if (options.logLevel) {
    process.env.LOG_LEVEL = options.logLevel;
    setDefaultLogLevel(options.logLevel);
  }
}
