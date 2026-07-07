import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_JSON_BODY_LIMIT_BYTES,
  parseBody,
  RequestBodyTooLargeError,
} from "../../vite-api-routes/types.js";

describe("vite route body parser", () => {
  it("applies a default JSON body limit when routes do not pass an explicit limit", async () => {
    const req = new EventEmitter() as EventEmitter & { destroy: ReturnType<typeof vi.fn> };
    req.destroy = vi.fn();

    const parsed = parseBody(req as never);
    req.emit("data", Buffer.alloc(DEFAULT_JSON_BODY_LIMIT_BYTES + 1));

    await expect(parsed).rejects.toBeInstanceOf(RequestBodyTooLargeError);
    expect(req.destroy).not.toHaveBeenCalled();
  });

  it("does not destroy the socket before callers can send oversized-body responses", async () => {
    const req = new EventEmitter() as EventEmitter & { destroy: ReturnType<typeof vi.fn> };
    req.destroy = vi.fn();

    const parsed = parseBody(req as never, 4);
    req.emit("data", Buffer.from('{"payload":"xxxx"}'));

    await expect(parsed).rejects.toBeInstanceOf(RequestBodyTooLargeError);
    expect(req.destroy).not.toHaveBeenCalled();
  });
});
