import { describe, expect, it, vi } from "vitest";
import { pluginRoutes } from "../../src/api/plugins.js";
import type { AppServices } from "../../src/bootstrap.js";

function createServices(store: Record<string, unknown>): AppServices {
  return {
    pluginLoader: {
      loadAll: vi.fn().mockResolvedValue(undefined),
      getAll: vi.fn().mockReturnValue([
        {
          enabled: true,
          manifest: { id: "timeblocking", permissions: [] },
          instance: { store },
        },
      ]),
    },
  } as unknown as AppServices;
}

function rpcRequest(method: string, args: unknown[]): Request {
  return new Request("http://localhost/timeblocking/rpc", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method, args }),
  });
}

describe("timeblocking RPC route", () => {
  it("routes updateSlot calls to the timeblocking store", async () => {
    const updatedSlot = { id: "slot-1", title: "Deep Work", taskIds: [] };
    const store = {
      updateSlot: vi.fn().mockResolvedValue(updatedSlot),
    };
    const app = pluginRoutes(createServices(store));

    const res = await app.request(rpcRequest("updateSlot", ["slot-1", { taskIds: [] }]));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ result: updatedSlot });
    expect(store.updateSlot).toHaveBeenCalledWith("slot-1", { taskIds: [] });
  });

  it("routes deleteSlot calls to the timeblocking store", async () => {
    const store = {
      deleteSlot: vi.fn().mockResolvedValue(undefined),
    };
    const app = pluginRoutes(createServices(store));

    const res = await app.request(rpcRequest("deleteSlot", ["slot-1"]));

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({ result: null });
    expect(store.deleteSlot).toHaveBeenCalledWith("slot-1");
  });

  it("rejects malformed slot updates before reaching the store", async () => {
    const store = {
      updateSlot: vi.fn(),
    };
    const app = pluginRoutes(createServices(store));

    const res = await app.request(rpcRequest("updateSlot", ["slot-1", null]));

    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toEqual({
      error: "slot updates (args[1]) must be an object",
    });
    expect(store.updateSlot).not.toHaveBeenCalled();
  });
});
