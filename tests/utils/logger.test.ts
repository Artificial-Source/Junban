import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createLogger, setDefaultLogLevel } from "../../src/utils/logger.js";

describe("createLogger", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    // Reset default level
    setDefaultLogLevel("info");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("includes module field in JSON output", () => {
    const logger = createLogger("test-module");
    logger.info("hello");

    expect(errorSpy).toHaveBeenCalledOnce();
    const parsed = JSON.parse(errorSpy.mock.calls[0][0]);
    expect(parsed.module).toBe("test-module");
    expect(parsed.level).toBe("info");
    expect(parsed.msg).toBe("hello");
    expect(parsed.time).toBeDefined();
  });

  it("passes data fields through to JSON output", () => {
    const logger = createLogger("data-test", "debug");
    logger.info("with data", { count: 5, name: "foo" });

    const parsed = JSON.parse(errorSpy.mock.calls[0][0]);
    expect(parsed.count).toBe(5);
    expect(parsed.name).toBe("foo");
  });

  it("routes every Node log severity to console.error", () => {
    const logger = createLogger("routing", "debug");
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");

    expect(errorSpy).toHaveBeenCalledTimes(4);
    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("keeps browser console severity routing", () => {
    vi.stubGlobal("window", {});
    const logger = createLogger("routing", "debug");
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");

    expect(logSpy).toHaveBeenCalledTimes(2);
    expect(warnSpy).toHaveBeenCalledOnce();
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it("filters messages below the threshold", () => {
    const logger = createLogger("filter", "warn");
    logger.debug("d");
    logger.info("i");
    logger.warn("w");
    logger.error("e");

    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });

  it("uses default level when no explicit level given", () => {
    setDefaultLogLevel("error");
    const logger = createLogger("default-test");

    logger.info("should not appear");
    logger.warn("should not appear");
    logger.error("should appear");

    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it("explicit level overrides the default", () => {
    setDefaultLogLevel("error");
    const logger = createLogger("override-test", "debug");

    logger.debug("should appear");
    expect(errorSpy).toHaveBeenCalledOnce();
  });
});
