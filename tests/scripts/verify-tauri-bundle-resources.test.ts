import { describe, expect, it } from "vitest";
import { verifyLinuxDesktopServerBundleListing } from "../../scripts/verify-tauri-bundle-resources.mjs";

const PREFIX = "-rw-r--r-- root/root 1 2026-01-01 00:00 usr/lib/Junban/resources";
const completeListing = [
  `${PREFIX}/desktop-server/artifact/manifest.json`,
  `${PREFIX}/desktop-server/artifact/bin/junban-desktop-server-x86_64-unknown-linux-gnu`,
  `${PREFIX}/desktop-server/artifact/resources/desktop-server/server.mjs`,
  `${PREFIX}/desktop-server/artifact/resources/desktop-server/frontend/index.html`,
  `${PREFIX}/desktop-server/artifact/resources/desktop-server/node_modules/better-sqlite3/build/Release/better_sqlite3.node`,
].join("\n");

describe("Tauri release bundle desktop-server resources", () => {
  it("requires the manifest, runtime, server, frontend, and native addon recursively", () => {
    expect(verifyLinuxDesktopServerBundleListing(completeListing)).toHaveLength(5);
    for (const required of [
      "manifest.json",
      "junban-desktop-server",
      "server.mjs",
      "frontend",
      "better_sqlite3.node",
    ]) {
      expect(() =>
        verifyLinuxDesktopServerBundleListing(
          completeListing
            .split("\n")
            .filter((line) => !line.includes(required))
            .join("\n"),
        ),
      ).toThrow(/missing/);
    }
  });
});
