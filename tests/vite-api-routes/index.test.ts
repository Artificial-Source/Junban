import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { registerRoutes } from "../../vite-api-routes/index.js";

describe("Vite API route registration", () => {
  it("registers the complete route stack without resolving application services", () => {
    const use = vi.fn();
    const getServices = vi.fn();

    registerRoutes({ middlewares: { use } } as never, getServices);

    expect(use.mock.calls.length).toBeGreaterThan(0);
    expect(use.mock.calls.every(([handler]) => typeof handler === "function")).toBe(true);
    expect(getServices).not.toHaveBeenCalled();
  });

  it("terminates unknown API pathnames with canonical JSON before SPA fallback", async () => {
    const handlers: Array<
      (req: Record<string, unknown>, res: Record<string, unknown>, next: () => void) => unknown
    > = [];
    registerRoutes(
      {
        middlewares: {
          use: (handler: (typeof handlers)[number]) => handlers.push(handler),
        },
      } as never,
      vi.fn(),
    );
    const terminal = handlers.at(-1)!;
    const req = Readable.from([]) as Record<string, unknown>;
    req.url = "/api/unknown?source=browser";
    req.method = "GET";
    req.headers = { host: "localhost" };
    let text = "";
    const res = {
      statusCode: 200,
      writableEnded: false,
      headersSent: false,
      setHeader: vi.fn(),
      end(chunk?: string) {
        this.writableEnded = true;
        text += chunk ?? "";
      },
    };
    const next = vi.fn();

    await terminal(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(text)).toEqual({ error: "Not found", code: "NOT_FOUND" });
  });
});
