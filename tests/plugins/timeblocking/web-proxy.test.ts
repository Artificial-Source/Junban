import { afterEach, describe, expect, it, vi } from "vitest";
import { TimeBlockStoreProxy } from "../../../src/plugins/builtin/timeblocking/web-proxy.js";
import type { TimeSlot } from "../../../src/plugins/builtin/timeblocking/types.js";

function rpcResponse(result: unknown): Response {
  return new Response(JSON.stringify({ result }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function parseRpcCall(init?: RequestInit): { method: string; args: unknown[] } {
  return JSON.parse(String(init?.body)) as { method: string; args: unknown[] };
}

describe("TimeBlockStoreProxy", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("updates and deletes slots through RPC while keeping its cache in sync", async () => {
    const slot: TimeSlot = {
      id: "slot-1",
      title: "Morning",
      date: "2026-06-02",
      startTime: "09:00",
      endTime: "10:00",
      taskIds: ["task-1"],
      createdAt: "2026-06-02T09:00:00.000Z",
      updatedAt: "2026-06-02T09:00:00.000Z",
    };
    const updatedSlot = { ...slot, title: "Deep Work", taskIds: [] };
    const methods: string[] = [];

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { method } = parseRpcCall(init);
      methods.push(method);
      switch (method) {
        case "listBlocks":
          return rpcResponse([]);
        case "listSlots":
          return rpcResponse([slot]);
        case "updateSlot":
          return rpcResponse(updatedSlot);
        case "deleteSlot":
          return rpcResponse(null);
        default:
          return new Response(JSON.stringify({ error: `Unexpected method: ${method}` }), {
            status: 400,
            headers: { "Content-Type": "application/json" },
          });
      }
    });
    vi.stubGlobal("fetch", fetchMock);

    const store = new TimeBlockStoreProxy();
    await store.refresh();

    expect(store.listSlots()).toEqual([slot]);

    await expect(store.updateSlot("slot-1", { title: "Deep Work", taskIds: [] })).resolves.toEqual(
      updatedSlot,
    );
    expect(store.listSlots()).toEqual([updatedSlot]);

    await expect(store.deleteSlot("slot-1")).resolves.toBeUndefined();
    expect(store.listSlots()).toEqual([]);
    expect(methods).toEqual(["listBlocks", "listSlots", "updateSlot", "deleteSlot"]);
  });
});
