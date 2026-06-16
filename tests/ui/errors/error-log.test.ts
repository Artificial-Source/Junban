import { afterEach, describe, expect, it } from "vitest";
import {
  clearErrorLog,
  formatErrorLog,
  getErrorLogEntries,
  installGlobalErrorHandlers,
  recordError,
  resetGlobalErrorHandlersForTest,
} from "../../../src/ui/errors/error-log.js";

describe("error log", () => {
  afterEach(() => {
    resetGlobalErrorHandlersForTest();
    clearErrorLog();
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
});
