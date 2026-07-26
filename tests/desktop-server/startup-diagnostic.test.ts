import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  createErrorMessage,
  serializeDesktopServerMessage,
} from "../../src/desktop-server/protocol.js";
import {
  DESKTOP_SERVER_STARTUP_DIAGNOSTIC_MAX_BYTES,
  DESKTOP_SERVER_STARTUP_DIAGNOSTIC_MAX_CAUSES,
  serializeDesktopServerStartupDiagnostic,
} from "../../src/desktop-server/startup-diagnostic.js";

const APP_VERSION = JSON.parse(
  readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
).version;

describe("desktop-server startup diagnostics", () => {
  it("emits one bounded JSON line with only protocol and allowlisted errno fields", () => {
    const sensitive = "/private/tasks/customer-token";
    const root = Object.assign(new Error(`cannot fsync ${sensitive}`), {
      code: "EPERM",
      syscall: "fsync",
      path: sensitive,
      token: "secret-token",
      task: "sensitive task title",
    });

    const line = serializeDesktopServerStartupDiagnostic("STARTUP_FAILED", root);

    expect(Buffer.byteLength(line, "utf8")).toBeLessThanOrEqual(
      DESKTOP_SERVER_STARTUP_DIAGNOSTIC_MAX_BYTES,
    );
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    expect(JSON.parse(line)).toEqual({
      level: "error",
      module: "desktop-server",
      code: "STARTUP_FAILED",
      causes: [{ code: "EPERM", syscall: "fsync" }],
    });
    expect(line).not.toContain(sensitive);
    expect(line).not.toContain("secret-token");
    expect(line).not.toContain("sensitive task title");
  });

  it("bounds circular and deeply nested causes", () => {
    const first: { code: string; syscall: string; cause?: unknown } = {
      code: "EIO",
      syscall: "fsync",
    };
    const second: { code: string; syscall: string; cause?: unknown } = {
      code: "EACCES",
      syscall: "open",
      cause: first,
    };
    first.cause = second;

    expect(JSON.parse(serializeDesktopServerStartupDiagnostic("STARTUP_FAILED", first))).toEqual({
      level: "error",
      module: "desktop-server",
      code: "STARTUP_FAILED",
      causes: [
        { code: "EIO", syscall: "fsync" },
        { code: "EACCES", syscall: "open" },
      ],
    });

    let nested: unknown = undefined;
    for (let index = 0; index < 20; index += 1) {
      nested = { code: `E${index}`, syscall: "fsync", cause: nested };
    }
    const parsed = JSON.parse(
      serializeDesktopServerStartupDiagnostic("STARTUP_FAILED", nested),
    ) as { causes: unknown[] };
    expect(parsed.causes).toHaveLength(DESKTOP_SERVER_STARTUP_DIAGNOSTIC_MAX_CAUSES);
  });

  it("drops malformed tokens and tolerates hostile accessors", () => {
    const malformed = {
      code: "EPERM\n/private/path",
      syscall: "fsync /private/path",
      message: "sensitive",
      cause: new Proxy(
        {},
        {
          get() {
            throw new Error("hostile getter secret");
          },
        },
      ),
    };

    const line = serializeDesktopServerStartupDiagnostic("STORAGE_AUTHORITY_FAILED", malformed);
    expect(JSON.parse(line)).toEqual({
      level: "error",
      module: "desktop-server",
      code: "STORAGE_AUTHORITY_FAILED",
      causes: [],
    });
    expect(line).not.toContain("private");
    expect(line).not.toContain("sensitive");
    expect(line).not.toContain("hostile");
  });

  it("does not alter the stdout protocol error line", () => {
    expect(serializeDesktopServerMessage(createErrorMessage(APP_VERSION, "STARTUP_FAILED"))).toBe(
      `{"kind":"error","protocol":2,"buildVersion":"${APP_VERSION}","code":"STARTUP_FAILED"}\n`,
    );
  });
});
