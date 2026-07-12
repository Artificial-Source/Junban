import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createPluginRuntimeConfig } from "../../src/bootstrap.js";
import { loadEnv } from "../../src/config/env.js";

describe("loadEnv", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    // Start with a clean env for each test
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it("returns defaults when no env vars set", () => {
    const env = loadEnv();
    expect(env.JUNBAN_PROFILE).toBe("daily");
    expect(env.DB_PATH).toBe("./data/junban.db");
    expect(env.STORAGE_MODE).toBe("sqlite");
    expect(env.MARKDOWN_PATH).toBe("./tasks/");
    expect(env.JUNBAN_MARKDOWN_PRIVATE).toBe(true);
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.PORT).toBe(5173);
    expect(env.API_SERVE_FRONTEND).toBe(false);
    expect(env.DEFAULT_THEME).toBe("light");
    expect(env.NLP_LOCALE).toBe("en");
    expect(env.PLUGIN_DIR).toBe("./plugins/");
    expect(env.PLUGIN_SANDBOX).toBe(true);
    expect(env.PLUGIN_MAX_SIZE_MB).toBe(10);
    expect(env.CLI_OUTPUT_FORMAT).toBe("text");
  });

  it("uses dev profile defaults when JUNBAN_PROFILE=dev", () => {
    process.env.JUNBAN_PROFILE = "dev";

    const env = loadEnv();

    expect(env.JUNBAN_PROFILE).toBe("dev");
    expect(env.DB_PATH).toBe("./data/dev/junban.db");
    expect(env.MARKDOWN_PATH).toBe("./tasks/dev/");
  });

  it("rejects invalid JUNBAN_PROFILE", () => {
    process.env.JUNBAN_PROFILE = "staging";
    expect(() => loadEnv()).toThrow();
  });

  it("lets explicit paths override profile defaults", () => {
    process.env.JUNBAN_PROFILE = "dev";
    process.env.DB_PATH = "/tmp/custom.db";
    process.env.MARKDOWN_PATH = "/tmp/tasks";

    const env = loadEnv();

    expect(env.DB_PATH).toBe("/tmp/custom.db");
    expect(env.MARKDOWN_PATH).toBe("/tmp/tasks");
  });

  it("reads custom DB_PATH", () => {
    process.env.DB_PATH = "/tmp/test.db";
    expect(loadEnv().DB_PATH).toBe("/tmp/test.db");
  });

  it("rejects empty DB_PATH", () => {
    process.env.DB_PATH = "   ";
    expect(() => loadEnv()).toThrow();
  });

  it("rejects DB_PATH with null byte", () => {
    process.env.DB_PATH = "bad\u0000path.db";
    expect(() => loadEnv()).toThrow();
  });

  it("reads STORAGE_MODE=markdown", () => {
    process.env.STORAGE_MODE = "markdown";
    expect(loadEnv().STORAGE_MODE).toBe("markdown");
  });

  it("trim/case-normalizes documented boolean values", () => {
    process.env.JUNBAN_MARKDOWN_PRIVATE = " FALSE ";
    process.env.API_SERVE_FRONTEND = " TrUe ";
    process.env.PLUGIN_SANDBOX = " false ";

    const env = loadEnv();
    expect(env.JUNBAN_MARKDOWN_PRIVATE).toBe(false);
    expect(env.API_SERVE_FRONTEND).toBe(true);
    expect(env.PLUGIN_SANDBOX).toBe(false);
  });

  it.each(["1", "0", "yes", "no", "enabled", "", "not-a-boolean"])(
    "rejects undocumented security boolean value %j",
    (value) => {
      process.env.API_SERVE_FRONTEND = value;
      expect(() => loadEnv()).toThrow(/API_SERVE_FRONTEND/);
    },
  );

  it("rejects empty MARKDOWN_PATH", () => {
    process.env.MARKDOWN_PATH = "";
    expect(() => loadEnv()).toThrow();
  });

  it("rejects MARKDOWN_PATH with null byte", () => {
    process.env.MARKDOWN_PATH = "tasks\u0000dev";
    expect(() => loadEnv()).toThrow();
  });

  it("rejects invalid STORAGE_MODE", () => {
    process.env.STORAGE_MODE = "postgres";
    expect(() => loadEnv()).toThrow();
  });

  it("reads LOG_LEVEL", () => {
    process.env.LOG_LEVEL = "debug";
    expect(loadEnv().LOG_LEVEL).toBe("debug");
  });

  it("rejects invalid LOG_LEVEL", () => {
    process.env.LOG_LEVEL = "verbose";
    expect(() => loadEnv()).toThrow();
  });

  it("coerces PORT to number", () => {
    process.env.PORT = "3000";
    expect(loadEnv().PORT).toBe(3000);
  });

  it("reads DEFAULT_THEME", () => {
    process.env.DEFAULT_THEME = "dark";
    expect(loadEnv().DEFAULT_THEME).toBe("dark");
  });

  it("rejects invalid DEFAULT_THEME", () => {
    process.env.DEFAULT_THEME = "solarized";
    expect(() => loadEnv()).toThrow();
  });

  it("rejects malformed private-storage and plugin-runtime booleans", () => {
    process.env.JUNBAN_MARKDOWN_PRIVATE = "off";
    expect(() => loadEnv()).toThrow(/JUNBAN_MARKDOWN_PRIVATE/);

    delete process.env.JUNBAN_MARKDOWN_PRIVATE;
    process.env.PLUGIN_SANDBOX = "truthy";
    expect(() => loadEnv()).toThrow(/PLUGIN_SANDBOX/);
  });

  it("reads and resolves non-default plugin runtime configuration", () => {
    const env = loadEnv({
      PLUGIN_DIR: "./extensions",
      PLUGIN_REGISTRY_URL: "./fixtures/custom-registry.json",
      PLUGIN_MAX_SIZE_MB: "7.5",
    });

    expect(env.PLUGIN_REGISTRY_URL).toBe("./fixtures/custom-registry.json");
    expect(createPluginRuntimeConfig(env, "/workspace/junban")).toEqual({
      directory: "/workspace/junban/extensions",
      registrySource: "/workspace/junban/fixtures/custom-registry.json",
      maxArchiveBytes: 7.5 * 1024 * 1024,
    });
  });

  it("preserves configured HTTP plugin registry URLs", () => {
    const env = loadEnv({
      PLUGIN_REGISTRY_URL: "https://example.com/registry.json",
    });
    expect(createPluginRuntimeConfig(env, "/workspace/junban").registrySource).toBe(
      "https://example.com/registry.json",
    );
  });

  it.each(["", "ftp://example.com/registry.json", "https:// invalid", "bad\u0000path"])(
    "rejects invalid plugin registry source %j",
    (value) => {
      expect(() => loadEnv({ PLUGIN_REGISTRY_URL: value })).toThrow(/plugin registry/i);
    },
  );

  it.each(["0", "-1", "Infinity", "1025"])("rejects invalid plugin archive size %j", (value) => {
    expect(() => loadEnv({ PLUGIN_MAX_SIZE_MB: value })).toThrow();
  });

  it("rejects empty PLUGIN_DIR", () => {
    process.env.PLUGIN_DIR = "   ";
    expect(() => loadEnv()).toThrow();
  });

  it("rejects PLUGIN_DIR with null byte", () => {
    process.env.PLUGIN_DIR = "plugins\u0000bad";
    expect(() => loadEnv()).toThrow();
  });

  it("CLI_OUTPUT_FORMAT accepts json", () => {
    process.env.CLI_OUTPUT_FORMAT = "json";
    expect(loadEnv().CLI_OUTPUT_FORMAT).toBe("json");
  });

  it("rejects invalid CLI_OUTPUT_FORMAT", () => {
    process.env.CLI_OUTPUT_FORMAT = "yaml";
    expect(() => loadEnv()).toThrow();
  });
});
