import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isStandaloneMigrationEntrypoint } from "../../src/db/migrate.js";

async function sourceFiles(directory: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && (entry.name === "target" || entry.name === "gen")) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await sourceFiles(absolute)));
    else if (/\.(?:rs|json|ts|tsx)$/.test(entry.name)) result.push(absolute);
  }
  return result;
}

describe("Phase 1 desktop-server dormancy", () => {
  it("does not activate the migration CLI main block from a bundled server entry", () => {
    expect(
      isStandaloneMigrationEntrypoint(
        "file:///artifact/resources/desktop-server/server.mjs",
        "/artifact/resources/desktop-server/server.mjs",
      ),
    ).toBe(false);
    expect(
      isStandaloneMigrationEntrypoint(
        "file:///checkout/src/db/migrate.ts",
        "/checkout/src/db/migrate.ts",
      ),
    ).toBe(true);
  });

  it("has no Tauri or packaged-renderer startup reference to the staged sidecar", async () => {
    const files = [
      ...(await sourceFiles(path.resolve("src-tauri"))),
      path.resolve("src/ui/api/helpers.ts"),
      path.resolve("src/ui/main.tsx"),
    ];
    for (const file of files) {
      const contents = await readFile(file, "utf8");
      expect(contents, path.relative(process.cwd(), file)).not.toMatch(
        /JUNBAN_DESKTOP_SIDECAR|desktop-server|build:desktop-server/,
      );
    }
  });
});
