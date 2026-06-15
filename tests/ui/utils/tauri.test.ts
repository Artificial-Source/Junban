import { afterEach, describe, expect, it } from "vitest";
import { isTauri } from "../../../src/utils/tauri.js";

function setRuntimeFlag(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, {
    configurable: true,
    value,
  });
}

function clearRuntimeFlags() {
  Reflect.deleteProperty(globalThis, "isTauri");
  Reflect.deleteProperty(globalThis, "__TAURI__");
  Reflect.deleteProperty(globalThis, "__TAURI_INTERNALS__");
}

describe("isTauri", () => {
  afterEach(() => {
    clearRuntimeFlags();
  });

  it("returns false without Tauri runtime globals", () => {
    clearRuntimeFlags();
    expect(isTauri()).toBe(false);
  });

  it("detects Tauri v2 runtime flag", () => {
    setRuntimeFlag("isTauri", true);
    expect(isTauri()).toBe(true);
  });

  it("detects legacy global API", () => {
    setRuntimeFlag("__TAURI__", {});
    expect(isTauri()).toBe(true);
  });

  it("detects internal Tauri runtime global", () => {
    setRuntimeFlag("__TAURI_INTERNALS__", {});
    expect(isTauri()).toBe(true);
  });
});
