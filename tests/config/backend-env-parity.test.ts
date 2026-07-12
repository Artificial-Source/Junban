import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { settingsRoutes } from "../../src/api/settings.js";
import { loadEnv } from "../../src/config/env.js";
import { registerSettingsRoutes } from "../../vite-api-routes/settings.js";

describe("validated backend env parity", () => {
  const env = loadEnv({
    API_TOKEN: "from-dotenv",
    STORAGE_MODE: "markdown",
    MARKDOWN_PATH: "./custom-markdown",
    JUNBAN_MARKDOWN_PRIVATE: "false",
    API_SERVE_FRONTEND: "true",
  });

  it("keeps secrets, storage paths, and booleans in the parsed server config", () => {
    expect(env).toMatchObject({
      API_TOKEN: "from-dotenv",
      STORAGE_MODE: "markdown",
      MARKDOWN_PATH: "./custom-markdown",
      JUNBAN_MARKDOWN_PRIVATE: false,
      API_SERVE_FRONTEND: true,
    });
  });

  it("reports the same parsed storage config through Hono", async () => {
    const app = new Hono();
    app.route(
      "/api/settings",
      settingsRoutes({
        env,
        storage: {},
      } as never),
    );

    const response = await app.request("http://localhost/api/settings/storage");

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      mode: "markdown",
      path: "./custom-markdown",
    });
  });

  it("reports the same parsed storage config through Vite inline routes", async () => {
    const handlers: Array<(req: any, res: any, next: () => void) => unknown> = [];
    const server = {
      middlewares: { use: vi.fn((handler) => handlers.push(handler)) },
    } as never;
    registerSettingsRoutes(server, async () => ({ env }) as never);

    const req = { url: "/api/settings/storage", method: "GET" };
    let body = "";
    const res = {
      setHeader: vi.fn(),
      end: vi.fn((chunk: string) => {
        body = chunk;
      }),
    };

    async function dispatch(index: number): Promise<void> {
      if (index >= handlers.length || body) return;
      let nextPromise: Promise<void> | undefined;
      await handlers[index](req, res, () => {
        nextPromise = dispatch(index + 1);
      });
      await nextPromise;
    }
    await dispatch(0);

    expect(JSON.parse(body)).toEqual({
      mode: "markdown",
      path: "./custom-markdown",
    });
  });
});
