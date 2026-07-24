import fs from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import playwrightConfig from "../../playwright.config.js";

describe("Playwright web server configuration", () => {
  it("passes E2E values through cross-platform webServer.env", () => {
    const webServer = playwrightConfig.webServer as {
      command: string;
      env: Record<string, string>;
    };

    expect(webServer.command).toBe("pnpm dev:full");
    expect(webServer.env).toMatchObject({
      E2E_MODE: "true",
      API_TOKEN: process.env.E2E_API_TOKEN ?? "junban-explicit-e2e-token",
    });
    expect(webServer.command).not.toMatch(/E2E_MODE|API_TOKEN|DB_PATH/);

    const configuredDbPath = webServer.env.DB_PATH;
    if (process.env.E2E_DB_PATH) {
      expect(configuredDbPath).toBe(process.env.E2E_DB_PATH);
    } else {
      expect(path.basename(configuredDbPath)).toBe("junban.db");
      expect(
        path.resolve(configuredDbPath).startsWith(`${path.resolve(tmpdir())}${path.sep}`),
      ).toBe(true);
    }
  });

  it("waits for Hono liveness through Vite's IPv4 proxy", () => {
    const webServer = playwrightConfig.webServer as { url: string };

    expect(webServer.url).toBe("http://127.0.0.1:5173/api/health");
  });

  it("binds the dev:full Vite child to Playwright's IPv4 host", () => {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "package.json"), "utf-8"),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts["dev:full"]).toContain(
      "VITE_USE_BACKEND=true vite --host 127.0.0.1",
    );
  });
});
