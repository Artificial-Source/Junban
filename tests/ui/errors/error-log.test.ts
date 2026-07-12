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

  it("redacts signed URLs from persisted error messages, stacks, and details", () => {
    const signedUrl =
      "https://user:password@example.com/plugin.tar.gz?api_key=secret#signed-fragment";
    recordError("api.fetch", new Error(`Request to ${signedUrl} failed`), { url: signedUrl });

    const [entry] = getErrorLogEntries();
    expect(entry.message).toContain("https://example.com/plugin.tar.gz");
    expect(entry.details).toContain("https://example.com/plugin.tar.gz");
    expect(JSON.stringify(entry)).not.toContain("password");
    expect(JSON.stringify(entry)).not.toContain("api_key");
    expect(JSON.stringify(entry)).not.toContain("secret");
    expect(JSON.stringify(entry)).not.toContain("signed-fragment");
  });

  it("redacts the current URL in copied support logs", () => {
    window.history.replaceState({}, "", "/plugins/store?api_key=secret#signed-fragment");

    const output = formatErrorLog();

    expect(output).toContain("/plugins/store");
    expect(output).not.toContain("api_key");
    expect(output).not.toContain("secret");
    expect(output).not.toContain("signed-fragment");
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

  it("sanitizes and rewrites legacy persisted signed URLs before support-log formatting", async () => {
    const signedUrl =
      "https://legacy-user:legacy-pass@example.com/archive.tar.gz?X-Amz-Signature=old-secret#old-fragment";
    window.localStorage.setItem(
      PERSISTED_LOG_STORAGE_KEY,
      JSON.stringify([
        {
          id: "legacy-1",
          time: "2026-06-18T22:41:19.178Z",
          source: `plugin.registry ${signedUrl}`,
          message: `Download failed at ${signedUrl}`,
          stack: `Error: ${signedUrl}`,
          details: JSON.stringify({ url: signedUrl }),
        },
      ]),
    );

    await loadPersistedErrorLog();

    const supportLog = formatErrorLog();
    const rewritten = window.localStorage.getItem(PERSISTED_LOG_STORAGE_KEY) ?? "";
    const inMemory = JSON.stringify(getErrorLogEntries());
    for (const output of [supportLog, rewritten, inMemory]) {
      expect(output).toContain("https://example.com/archive.tar.gz");
      expect(output).not.toContain("legacy-user");
      expect(output).not.toContain("legacy-pass");
      expect(output).not.toContain("X-Amz-Signature");
      expect(output).not.toContain("old-secret");
      expect(output).not.toContain("old-fragment");
    }
  });
});
