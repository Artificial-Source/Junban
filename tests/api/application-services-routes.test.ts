import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { commentRoutes } from "../../src/api/comments.js";
import { settingsRoutes } from "../../src/api/settings.js";
import {
  POST_COMMIT_DURABILITY_ERROR_CODE,
  PostCommitDurabilityError,
  ValidationError,
} from "../../src/core/errors.js";

function makeApp() {
  const appSettingsService = {
    listForClient: vi.fn(() => ({ font_size: "16" })),
    getForClient: vi.fn(() => "16"),
    setForClient: vi.fn(),
  };
  const taskCommentService = {
    update: vi.fn(),
    delete: vi.fn(),
  };
  const services = {
    appSettingsService,
    taskCommentService,
    env: { STORAGE_MODE: "sqlite", DB_PATH: ":memory:", MARKDOWN_PATH: "" },
  };
  const app = new Hono();
  app.route("/settings", settingsRoutes(services as never));
  app.route("/comments", commentRoutes(services as never));
  return { app, appSettingsService, taskCommentService };
}

describe("Hono application-service adapters", () => {
  it("delegates settings and comment mutations without storage behavior", async () => {
    const { app, appSettingsService, taskCommentService } = makeApp();
    const setting = await app.request("http://localhost/settings/font_size", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: "18" }),
    });
    const comment = await app.request("http://localhost/comments/comment-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "edited" }),
    });

    expect(setting.status).toBe(200);
    expect(comment.status).toBe(200);
    expect(appSettingsService.setForClient).toHaveBeenCalledWith("font_size", { value: "18" });
    expect(taskCommentService.update).toHaveBeenCalledWith("comment-1", {
      content: "edited",
    });
  });

  it("maps canonical validation failures consistently", async () => {
    const { app, appSettingsService, taskCommentService } = makeApp();
    appSettingsService.setForClient.mockImplementationOnce(() => {
      throw new ValidationError("value must be a string");
    });
    taskCommentService.update.mockImplementationOnce(() => {
      throw new ValidationError("Validation failed");
    });

    const setting = await app.request("http://localhost/settings/font_size", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: 18 }),
    });
    const comment = await app.request("http://localhost/comments/comment-1", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: "" }),
    });

    expect(setting.status).toBe(400);
    await expect(setting.json()).resolves.toEqual({ error: "value must be a string" });
    expect(comment.status).toBe(400);
    await expect(comment.json()).resolves.toEqual({ error: "Validation failed" });
  });

  it("awaits committed durability failures and returns a retryable 503 envelope", async () => {
    const { app, appSettingsService, taskCommentService } = makeApp();
    appSettingsService.setForClient.mockImplementationOnce(() =>
      Promise.reject(new PostCommitDurabilityError(new Error("disk full"))),
    );
    taskCommentService.update.mockImplementationOnce(() =>
      Promise.reject(new PostCommitDurabilityError(new Error("disk full"))),
    );

    for (const response of [
      await app.request("http://localhost/settings/font_size", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "18" }),
      }),
      await app.request("http://localhost/comments/comment-1", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: "edited" }),
      }),
    ]) {
      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toMatchObject({
        code: POST_COMMIT_DURABILITY_ERROR_CODE,
        committed: true,
        retryable: true,
      });
    }
  });
});
