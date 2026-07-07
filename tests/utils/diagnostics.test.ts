import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearDiagnosticsForTests,
  getDiagnosticsSnapshot,
  recordDiagnostic,
} from "../../src/utils/diagnostics.js";

describe("diagnostics persistence", () => {
  const originalPath = process.env.JUNBAN_DIAGNOSTICS_PATH;
  const originalDbPath = process.env.DB_PATH;
  const originalProfile = process.env.JUNBAN_PROFILE;

  afterEach(() => {
    if (originalPath === undefined) {
      delete process.env.JUNBAN_DIAGNOSTICS_PATH;
    } else {
      process.env.JUNBAN_DIAGNOSTICS_PATH = originalPath;
    }
    if (originalDbPath === undefined) {
      delete process.env.DB_PATH;
    } else {
      process.env.DB_PATH = originalDbPath;
    }
    if (originalProfile === undefined) {
      delete process.env.JUNBAN_PROFILE;
    } else {
      process.env.JUNBAN_PROFILE = originalProfile;
    }
    clearDiagnosticsForTests();
  });

  it("writes recent diagnostics to the configured diagnostics file", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-diagnostics-test-"));
    const diagnosticsPath = path.join(tmpDir, "diagnostics.json");
    process.env.JUNBAN_DIAGNOSTICS_PATH = diagnosticsPath;

    recordDiagnostic(
      "migration",
      "Recovered from rollback artifact",
      { migration: "0010" },
      "warn",
    );

    const persisted = JSON.parse(fs.readFileSync(diagnosticsPath, "utf-8")) as {
      events: Array<{ source: string; message: string; level: string }>;
    };
    expect(persisted.events[0]).toMatchObject({
      source: "migration",
      message: "Recovered from rollback artifact",
      level: "warn",
    });

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("loads persisted diagnostics into a fresh in-memory snapshot", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-diagnostics-test-"));
    const diagnosticsPath = path.join(tmpDir, "diagnostics.json");
    process.env.JUNBAN_DIAGNOSTICS_PATH = diagnosticsPath;
    fs.writeFileSync(
      diagnosticsPath,
      JSON.stringify({
        events: [
          {
            time: "2026-01-01T00:00:00.000Z",
            source: "storage",
            level: "error",
            message: "Recovered markdown rollback artifact",
          },
        ],
      }),
      "utf-8",
    );

    const snapshot = getDiagnosticsSnapshot();

    expect(snapshot.latestBySource.storage).toMatchObject({
      level: "error",
      message: "Recovered markdown rollback artifact",
    });

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("merges existing persisted diagnostics when recording a new event", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-diagnostics-test-"));
    const diagnosticsPath = path.join(tmpDir, "diagnostics.json");
    process.env.JUNBAN_DIAGNOSTICS_PATH = diagnosticsPath;
    fs.writeFileSync(
      diagnosticsPath,
      JSON.stringify({
        events: [
          {
            time: "2026-01-01T00:00:00.000Z",
            source: "storage",
            level: "warn",
            message: "Recovered database backup",
          },
        ],
      }),
      "utf-8",
    );

    recordDiagnostic("api", "Invalid request", undefined, "warn");

    const persisted = JSON.parse(fs.readFileSync(diagnosticsPath, "utf-8")) as {
      events: Array<{ source: string; message: string }>;
    };
    expect(persisted.events.map((event) => event.source)).toEqual(["api", "storage"]);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("does not throw when browser localStorage is unavailable", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        get localStorage() {
          throw new Error("blocked");
        },
      },
    });
    try {
      expect(() => recordDiagnostic("storage", "Local storage blocked")).not.toThrow();
      expect(() => getDiagnosticsSnapshot()).not.toThrow();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "window", originalDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, "window");
      }
    }
  });

  it("uses the profile-derived database path by default", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-diagnostics-test-"));
    const originalCwd = process.cwd();
    process.chdir(tmpDir);
    try {
      delete process.env.JUNBAN_DIAGNOSTICS_PATH;
      delete process.env.DB_PATH;
      process.env.JUNBAN_PROFILE = "dev";

      recordDiagnostic("storage", "Using default dev diagnostics path");

      expect(fs.existsSync(path.join(tmpDir, "data", "dev", "diagnostics.json"))).toBe(true);
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
