import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const serverSource = fs.readFileSync(path.resolve("src/mcp/server.ts"), "utf8");

describe("MCP stdio console purity", () => {
  it("redirects console.debug to stderr and restores it on the SIGINT path", () => {
    expect(serverSource).toMatch(/const originalConsoleDebug = console\.debug;/);
    expect(serverSource).toMatch(
      /console\.debug = \(\.\.\.args: unknown\[\]\) => process\.stderr\.write/,
    );
    expect(serverSource).toMatch(
      /process\.on\("SIGINT",[\s\S]*console\.debug = originalConsoleDebug;/,
    );
  });
});
