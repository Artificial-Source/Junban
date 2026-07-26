import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyEarlyEofStdout,
  formatEarlyEofDiagnostic,
  MAX_PROTOCOL_BYTES,
} from "../../scripts/desktop-server-early-eof-diagnostic.mjs";

const APP_VERSION = JSON.parse(
  readFileSync(path.join(process.cwd(), "package.json"), "utf8"),
).version;
const manifest = { protocol: 2, appVersion: APP_VERSION };

function line(value: object): Buffer {
  return Buffer.from(`${JSON.stringify(value)}\n`);
}

const ready = { kind: "ready", protocol: 2, buildVersion: APP_VERSION, port: 4822 };
const error = {
  kind: "error",
  protocol: 2,
  buildVersion: APP_VERSION,
  code: "STARTUP_FAILED",
};

describe("desktop-server early-EOF diagnostics", () => {
  it("classifies one strict ready or error protocol line without reporting its port", () => {
    expect(classifyEarlyEofStdout(line(ready), manifest)).toEqual({
      stdout: "valid",
      kind: "ready",
    });
    expect(classifyEarlyEofStdout(line(error), manifest)).toEqual({
      stdout: "valid",
      kind: "error",
      code: "STARTUP_FAILED",
    });
  });

  it("classifies empty, malformed, multiple, and oversized output without parsing it into detail", () => {
    expect(classifyEarlyEofStdout(Buffer.alloc(0), manifest)).toEqual({ stdout: "empty" });
    expect(classifyEarlyEofStdout(Buffer.from('{"token":"not-json"}\n'), manifest)).toEqual({
      stdout: "invalid",
    });
    expect(classifyEarlyEofStdout(Buffer.concat([line(ready), line(error)]), manifest)).toEqual({
      stdout: "multiple",
    });
    expect(classifyEarlyEofStdout(Buffer.alloc(MAX_PROTOCOL_BYTES + 1), manifest)).toEqual({
      stdout: "oversized",
    });
  });

  it("redacts untrusted process and stdout data and bounds the JSON detail", () => {
    const secret = `token=/private/path/build-${APP_VERSION}`;
    const detail = formatEarlyEofDiagnostic({
      exit: { code: secret, signal: "SIGNOTREAL" },
      stdout: Buffer.from(`${secret}\n`),
      manifest,
      databaseAbsent: false,
      ownerAbsent: false,
      listenerClosed: true,
    });

    expect(Buffer.byteLength(detail, "utf8")).toBeLessThanOrEqual(MAX_PROTOCOL_BYTES);
    expect(detail).not.toContain(secret);
    expect(JSON.parse(detail)).toEqual({
      exitCode: null,
      signal: "invalid",
      stdout: "invalid",
      databaseAbsent: false,
      ownerAbsent: false,
      listenerClosed: true,
    });
  });

  it("keeps only allowlisted signals and integer exit codes", () => {
    expect(
      JSON.parse(
        formatEarlyEofDiagnostic({
          exit: { code: 1, signal: "SIGTERM" },
          stdout: Buffer.alloc(0),
          manifest,
          databaseAbsent: true,
          ownerAbsent: true,
          listenerClosed: true,
        }),
      ),
    ).toMatchObject({ exitCode: 1, signal: "SIGTERM", stdout: "empty" });
  });

  it("checks database and listener absence before emitting an early-EOF failure", async () => {
    const source = await readFile(
      path.join(process.cwd(), "scripts", "test-desktop-server.mjs"),
      "utf8",
    );
    const databaseCheck = source.indexOf(
      "const databaseAbsent = await pathIsAbsent(run.database);",
    );
    const ownerCheck = source.indexOf("const ownerAbsent =");
    const listenerCheck = source.indexOf("const listenerClosed = await listenerIsClosed(port);");
    const failure = source.indexOf("formatEarlyEofDiagnostic({");

    expect(databaseCheck).toBeGreaterThan(-1);
    expect(ownerCheck).toBeGreaterThan(databaseCheck);
    expect(listenerCheck).toBeGreaterThan(ownerCheck);
    expect(failure).toBeGreaterThan(listenerCheck);
  });
});
