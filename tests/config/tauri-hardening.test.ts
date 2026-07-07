import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

function readJson<T>(relativePath: string): T {
  return JSON.parse(fs.readFileSync(path.join(process.cwd(), relativePath), "utf-8")) as T;
}

describe("Tauri hardening configuration", () => {
  it("does not keep the private updater signing key in the worktree", () => {
    expect(fs.existsSync(path.join(process.cwd(), "src-tauri/keys/update.key"))).toBe(false);
  });

  it("limits filesystem scope to app-owned storage", () => {
    const capability = readJson<{
      permissions: Array<string | { identifier?: string; allow?: Array<{ path: string }> }>;
    }>("src-tauri/capabilities/default.json");

    const fsScope = capability.permissions.find(
      (permission): permission is { identifier: string; allow: Array<{ path: string }> } =>
        typeof permission === "object" && permission.identifier === "fs:scope",
    );

    expect(fsScope).toBeDefined();
    const allowedPaths = fsScope?.allow.map((entry) => entry.path) ?? [];
    expect(allowedPaths).toEqual(["$APPDATA/ASF Junban", "$APPDATA/ASF Junban/**"]);
    expect(allowedPaths.join("\n")).not.toMatch(/\$DOCUMENT|\$DOWNLOAD/);
  });

  it("does not allow blanket https egress from the renderer CSP", () => {
    const config = readJson<{ app: { security: { csp: string } } }>("src-tauri/tauri.conf.json");

    expect(config.app.security.csp).not.toMatch(/connect-src[^;]*\shttps:(?:\s|;|$)/);
    expect(config.app.security.csp).not.toMatch(/http:\/\/localhost:\*/);
    expect(config.app.security.csp).not.toMatch(/http:\/\/127\.0\.0\.1:\*/);
    expect(config.app.security.csp).toContain("http://localhost:4822");
    expect(config.app.security.csp).toContain("https://api.openai.com");
  });
});
