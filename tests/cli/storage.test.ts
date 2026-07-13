import { describe, expect, it, vi } from "vitest";
import { getStorageStatusReport, reportStorageStatus } from "../../src/cli/commands/storage.js";
import {
  MARKDOWN_CAPACITY_MIGRATION_COMMAND,
  MARKDOWN_CAPACITY_MIGRATION_PROCEDURE,
} from "../../src/storage/markdown/capacity.js";

describe("storage status command", () => {
  it("reports Markdown count, ceiling, and migration procedure", () => {
    const services = {
      env: { STORAGE_MODE: "markdown", MARKDOWN_PATH: "./vault", DB_PATH: "./junban.db" },
      storage: {
        getCapacityInfo: () => ({
          recognizedFiles: 15_001,
          recognizedTaskFiles: 14_500,
          ceiling: 15_000,
          remainingFiles: 0,
          overLimit: true,
          mutationsAllowed: false,
          migrationCommand: MARKDOWN_CAPACITY_MIGRATION_COMMAND,
          migrationProcedure: ["Back up", "Dry run migrate", "Migrate", "Verify"],
        }),
        preflightRecognizedFileCapacity: vi.fn(),
      },
    } as never;

    expect(getStorageStatusReport(services)).toMatchObject({
      mode: "markdown",
      currentCount: 15_001,
      recognizedTaskFiles: 14_500,
      ceiling: 15_000,
      overLimit: true,
      migration: {
        command: MARKDOWN_CAPACITY_MIGRATION_COMMAND,
        procedure: MARKDOWN_CAPACITY_MIGRATION_PROCEDURE,
      },
    });
  });

  it("reports SQLite as uncapped", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const services = {
      env: { STORAGE_MODE: "sqlite", MARKDOWN_PATH: "./vault", DB_PATH: ":memory:" },
      storage: { listTasks: () => [{ id: "one" }] },
    } as never;

    reportStorageStatus(services);

    expect(log).toHaveBeenCalledWith("Ceiling: uncapped (SQLite)");
    log.mockRestore();
  });
});
