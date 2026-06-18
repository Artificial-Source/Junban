import { afterEach, describe, expect, it } from "vitest";
import {
  clearErrorLog,
  formatErrorLog,
  getErrorLogEntries,
  installGlobalErrorHandlers,
  loadPersistedErrorLog,
  recordError,
  resetGlobalErrorHandlersForTest,
} from "../../../src/ui/errors/error-log.js";

const PERSISTED_LOG_STORAGE_KEY = "junban:error-log:v1";

describe("error log", () => {
  afterEach(() => {
    clearErrorLog();
    resetGlobalErrorHandlersForTest();
    window.localStorage.removeItem(PERSISTED_LOG_STORAGE_KEY);
  });

  it("records and formats errors with details", () => {
    recordError("test.source", new SyntaxError("bad pattern"), { route: "today" });

    const [entry] = getErrorLogEntries();
    expect(entry).toMatchObject({
      source: "test.source",
      message: "SyntaxError: bad pattern",
    });

    const output = formatErrorLog();
    expect(output).toContain("ASF Junban Error Log");
    expect(output).toContain("Version: ");
    expect(output).toContain("Runtime: Browser");
    expect(output).toContain("test.source");
    expect(output).toContain('"route": "today"');
  });

  it("captures global window errors", () => {
    installGlobalErrorHandlers();

    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "global boom",
        error: new Error("global boom"),
        filename: "app.js",
        lineno: 12,
        colno: 3,
      }),
    );

    const [entry] = getErrorLogEntries();
    expect(entry).toMatchObject({
      source: "window.error",
      message: "global boom",
    });
    expect(entry.details).toContain('"filename": "app.js"');
  });

  it("loads persisted browser entries", async () => {
    window.localStorage.setItem(
      PERSISTED_LOG_STORAGE_KEY,
      JSON.stringify([
        {
          id: "persisted-1",
          time: "2026-06-18T22:41:19.178Z",
          source: "tasks.refresh",
          message: "table `app_settings` already exists",
        },
      ]),
    );

    await loadPersistedErrorLog();

    expect(getErrorLogEntries()).toEqual([
      expect.objectContaining({
        id: "persisted-1",
        source: "tasks.refresh",
      }),
    ]);
  });
});
