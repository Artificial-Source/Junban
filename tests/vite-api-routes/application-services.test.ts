import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import {
  POST_COMMIT_DURABILITY_ERROR_CODE,
  PostCommitDurabilityError,
  ValidationError,
} from "../../src/core/errors.js";
import { registerCommentRoutes } from "../../vite-api-routes/comments.js";
import { registerSettingsRoutes } from "../../vite-api-routes/settings.js";

type Handler = (
  req: Record<string, unknown>,
  res: Record<string, unknown>,
  next: (err?: unknown) => void,
) => unknown;

function createHarness(options: { bootstrapError?: Error } = {}) {
  const handlers: Handler[] = [];
  const appSettingsService = {
    listForClient: vi.fn(() => ({ font_size: "16" })),
    getForClient: vi.fn(() => "16"),
    setForClient: vi.fn(),
  };
  const taskCommentService = {
    list: vi.fn(() => []),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
  };
  const services = {
    appSettingsService,
    taskCommentService,
    storage: { listTaskActivity: vi.fn(() => []) },
    env: { STORAGE_MODE: "sqlite", DB_PATH: ":memory:", MARKDOWN_PATH: "" },
  };
  const server = {
    middlewares: { use: vi.fn((handler: Handler) => handlers.push(handler)) },
  } as never;
  const getServices = async () => {
    if (options.bootstrapError) throw options.bootstrapError;
    return services;
  };
  registerSettingsRoutes(server, getServices);
  registerCommentRoutes(server, getServices);

  async function request(method: string, url: string, body?: unknown) {
    const req = Readable.from(
      body === undefined ? [] : [Buffer.from(JSON.stringify(body))],
    ) as Record<string, unknown>;
    req.method = method;
    req.url = url;
    req.headers = { host: "localhost", "content-type": "application/json" };
    let ended = false;
    let text = "";
    const res = {
      statusCode: 200,
      setHeader: vi.fn(),
      end(chunk?: string | Buffer) {
        ended = true;
        if (chunk) text += chunk.toString();
      },
    } as Record<string, unknown>;

    async function dispatch(index: number): Promise<void> {
      if (ended || index >= handlers.length) return;
      let nextPromise: Promise<void> | undefined;
      const next = (err?: unknown) => {
        if (err) throw err;
        nextPromise = dispatch(index + 1);
      };
      await Promise.resolve(handlers[index](req, res, next));
      if (nextPromise) await nextPromise;
    }
    await dispatch(0);
    return { status: res.statusCode as number, json: text ? JSON.parse(text) : undefined };
  }

  return { request, appSettingsService, taskCommentService };
}

describe("Vite application-service adapter parity", () => {
  it("delegates the same settings and comment outcomes as Hono", async () => {
    const { request, appSettingsService, taskCommentService } = createHarness();
    const setting = await request("PUT", "/api/settings/font_size", { value: "18" });
    const comment = await request("PATCH", "/api/comments/comment-1", { content: "edited" });

    expect(setting).toEqual({ status: 200, json: { ok: true } });
    expect(comment).toEqual({ status: 200, json: { ok: true } });
    expect(appSettingsService.setForClient).toHaveBeenCalledWith("font_size", { value: "18" });
    expect(taskCommentService.update).toHaveBeenCalledWith("comment-1", {
      content: "edited",
    });
  });

  it("maps service validation and persistence failures without fallback writes", async () => {
    const { request, appSettingsService, taskCommentService } = createHarness();
    appSettingsService.setForClient.mockImplementationOnce(() => {
      throw new ValidationError("value must be a string");
    });
    taskCommentService.update.mockImplementationOnce(() => {
      throw new Error("persistence failed");
    });

    await expect(request("PUT", "/api/settings/font_size", { value: 18 })).resolves.toEqual({
      status: 400,
      json: { error: "value must be a string", code: "VALIDATION_ERROR" },
    });
    await expect(
      request("PATCH", "/api/comments/comment-1", { content: "edited" }),
    ).resolves.toEqual({
      status: 500,
      json: { error: "Internal server error", code: "INTERNAL_ERROR" },
    });
  });

  it("masks bootstrap failures and terminates settings and comment requests", async () => {
    const { request } = createHarness({ bootstrapError: new Error("private database path") });

    for (const [method, path] of [
      ["GET", "/api/settings"],
      ["GET", "/api/tasks/task-1/comments"],
      ["PATCH", "/api/comments/comment-1"],
    ] as const) {
      await expect(
        request(method, path, method === "PATCH" ? { content: "x" } : undefined),
      ).resolves.toEqual({
        status: 500,
        json: { error: "Internal server error", code: "INTERNAL_ERROR" },
      });
    }
  });

  it("awaits and preserves the committed durability failure envelope", async () => {
    const { request, appSettingsService, taskCommentService } = createHarness();
    appSettingsService.setForClient.mockImplementationOnce(() =>
      Promise.reject(new PostCommitDurabilityError(new Error("disk full"))),
    );
    taskCommentService.update.mockImplementationOnce(() =>
      Promise.reject(new PostCommitDurabilityError(new Error("disk full"))),
    );

    for (const response of [
      await request("PUT", "/api/settings/font_size", { value: "18" }),
      await request("PATCH", "/api/comments/comment-1", { content: "edited" }),
    ]) {
      expect(response.status).toBe(503);
      expect(response.json).toMatchObject({
        code: POST_COMMIT_DURABILITY_ERROR_CODE,
        committed: true,
        retryable: true,
      });
    }
  });
});
