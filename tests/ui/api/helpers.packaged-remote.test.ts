import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/utils/tauri.js", () => ({
  isTauri: () => true,
}));

import {
  BASE,
  getRemoteApiConfig,
  setRemoteApiConfig,
  supportsRemoteApiConfiguration,
  testRemoteApiConnection,
  useDirectServices,
} from "../../../src/ui/api/helpers.js";

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("packaged Tauri Remote Server contract", () => {
  it("ignores persisted and build-time remote configuration without opening direct services", () => {
    localStorage.setItem("junban.remoteApiUrl", "https://remote.example.com/api");
    localStorage.setItem("junban.remoteApiToken", "secret");

    expect(supportsRemoteApiConfiguration()).toBe(false);
    expect(getRemoteApiConfig()).toEqual({ url: "", token: "" });
    expect(useDirectServices()).toBe(false);
    expect(BASE).toBe("/api");
  });

  it("does not save or test arbitrary Remote Server endpoints", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    setRemoteApiConfig({ url: "https://remote.example.com/api", token: "secret" });

    expect(localStorage.getItem("junban.remoteApiUrl")).toBeNull();
    expect(localStorage.getItem("junban.remoteApiToken")).toBeNull();
    await expect(
      testRemoteApiConnection("https://remote.example.com/api", "secret"),
    ).rejects.toThrow(/not supported in desktop runtimes/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
