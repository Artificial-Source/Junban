import { describe, expect, it, vi } from "vitest";

const { serve } = vi.hoisted(() => ({ serve: vi.fn() }));

vi.mock("@hono/node-server", () => ({ serve }));

describe("server application import isolation", () => {
  it("does not listen, exit, or install process handlers when imported", async () => {
    const before = {
      SIGINT: process.listeners("SIGINT"),
      SIGTERM: process.listeners("SIGTERM"),
      uncaughtException: process.listeners("uncaughtException"),
      unhandledRejection: process.listeners("unhandledRejection"),
    };
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);

    await import("../../src/server-app.js");

    expect(serve).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    expect(process.listeners("SIGINT")).toEqual(before.SIGINT);
    expect(process.listeners("SIGTERM")).toEqual(before.SIGTERM);
    expect(process.listeners("uncaughtException")).toEqual(before.uncaughtException);
    expect(process.listeners("unhandledRejection")).toEqual(before.unhandledRejection);
  });
});
