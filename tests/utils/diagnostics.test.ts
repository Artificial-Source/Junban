import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
    if (process.platform !== "win32") {
      expect(fs.statSync(diagnosticsPath).mode & 0o777).toBe(0o600);
    }

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("repairs an existing diagnostics file before rewriting it", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-diagnostics-test-"));
    const diagnosticsPath = path.join(tmpDir, "diagnostics.json");
    process.env.JUNBAN_DIAGNOSTICS_PATH = diagnosticsPath;
    fs.writeFileSync(diagnosticsPath, JSON.stringify({ events: [] }), { mode: 0o644 });

    recordDiagnostic("privacy", "Repair diagnostic permissions");

    if (process.platform !== "win32") {
      expect(fs.statSync(diagnosticsPath).mode & 0o777).toBe(0o600);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it.skipIf(process.platform === "win32")(
    "refuses a symlink diagnostics path and reports an actionable warning",
    () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "junban-diagnostics-test-"));
      const targetPath = path.join(tmpDir, "external.json");
      const diagnosticsPath = path.join(tmpDir, "diagnostics.json");
      process.env.JUNBAN_DIAGNOSTICS_PATH = diagnosticsPath;
      fs.writeFileSync(targetPath, "external", { mode: 0o644 });
      fs.symlinkSync(targetPath, diagnosticsPath);
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

      recordDiagnostic("privacy", "Do not follow diagnostics link");

      expect(fs.readFileSync(targetPath, "utf8")).toBe("external");
      expect(fs.statSync(targetPath).mode & 0o777).toBe(0o644);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(/symbolic link/i));
      errorSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  );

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
