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

  it("decodes UTF-8 once after preserving split multibyte chunks", async () => {
    const req = new EventEmitter();
    const body = Buffer.from(JSON.stringify({ title: "割り当て ✅" }));
    const multibyteStart = body.indexOf(Buffer.from("割"));

    const parsed = parseBody(req as never);
    req.emit("data", body.subarray(0, multibyteStart + 1));
    req.emit("data", body.subarray(multibyteStart + 1, multibyteStart + 2));
    req.emit("data", body.subarray(multibyteStart + 2));
    req.emit("end");

    await expect(parsed).resolves.toEqual({ title: "割り当て ✅" });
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
