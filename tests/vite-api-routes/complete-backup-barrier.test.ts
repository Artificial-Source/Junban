import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { CompleteBackupRuntimeBarrier } from "../../src/application/complete-backup-runtime.js";
import { registerCompleteBackupBarrier } from "../../vite-api-routes/complete-backup-barrier.js";

function createRequest(runtime: CompleteBackupRuntimeBarrier) {
  type Handler = (
    req: Record<string, unknown>,
    res: Record<string, unknown>,
    next: (error?: unknown) => void,
  ) => unknown;
  const handlers: Handler[] = [];
  registerCompleteBackupBarrier(
    { middlewares: { use: (handler: Handler) => handlers.push(handler) } } as never,
    async () => ({ completeBackupRuntime: runtime }) as never,
  );

  return async (method: string, path: string) => {
    const req = Readable.from([]) as Record<string, unknown>;
    req.method = method;
    req.url = path;
    req.headers = { host: "localhost" };
    let body = "";
    let reachedNext = false;
    const res = {
      statusCode: 200,
      writableEnded: false,
      headersSent: false,
      setHeader: vi.fn(),
      end(chunk?: string) {
        this.writableEnded = true;
        body += chunk ?? "";
      },
    } as Record<string, unknown>;
    await Promise.resolve(
      handlers[0](req, res, () => {
        reachedNext = true;
      }),
    );
    return { status: res.statusCode, body, reachedNext };
  };
}

describe("Vite complete-backup cutover barrier", () => {
  it("blocks stale API work but permits health and restore replay admission", async () => {
    const runtime = new CompleteBackupRuntimeBarrier();
    runtime.failClosed();
    const request = createRequest(runtime);

    const blocked = await request("GET", "/api/tasks");
    expect(blocked.status).toBe(503);
    expect(JSON.parse(blocked.body)).toEqual({
      error: "Complete backup restore committed; restart Junban before using the application again",
      code: "RESTORE_RESTART_REQUIRED",
      details: { restartRequired: true },
      committed: false,
      retryable: false,
    });
    expect(blocked.reachedNext).toBe(false);
    await expect(request("GET", "/api/health")).resolves.toMatchObject({ reachedNext: true });
    await expect(request("POST", "/api/backup/complete")).resolves.toMatchObject({
      reachedNext: true,
    });
  });
});
