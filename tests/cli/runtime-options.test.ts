import { afterEach, describe, expect, it } from "vitest";
import { applyRuntimeOptions } from "../../src/cli/runtime-options.js";
import { setDefaultLogLevel } from "../../src/utils/logger.js";

const ENV_KEYS = [
  "JUNBAN_PROFILE",
  "DB_PATH",
  "STORAGE_MODE",
  "MARKDOWN_PATH",
  "LOG_LEVEL",
] as const;

describe("CLI runtime options", () => {
  const originalEnv = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const original = originalEnv.get(key);
      if (original === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = original;
      }
    }
    setDefaultLogLevel("info");
  });

  it("sets environment values before services bootstrap", () => {
    applyRuntimeOptions({
      profile: "dev",
      dbPath: "/tmp/junban-test.db",
      storageMode: "markdown",
      markdownPath: "/tmp/junban-tasks",
      logLevel: "debug",
    });

    expect(process.env.JUNBAN_PROFILE).toBe("dev");
    expect(process.env.DB_PATH).toBe("/tmp/junban-test.db");
    expect(process.env.STORAGE_MODE).toBe("markdown");
    expect(process.env.MARKDOWN_PATH).toBe("/tmp/junban-tasks");
    expect(process.env.LOG_LEVEL).toBe("debug");
  });
});
