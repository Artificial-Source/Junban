import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

const pluginSettingsMocks = vi.hoisted(() => ({
  getPluginSettings: vi.fn(),
  updatePluginSetting: vi.fn(),
}));

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    getPluginSettings: (...args: any[]) => pluginSettingsMocks.getPluginSettings(...args),
    updatePluginSetting: (...args: any[]) => pluginSettingsMocks.updatePluginSetting(...args),
  },
}));

import { PluginSettings } from "../../../src/ui/components/plugin-browser/PluginSettingsPanel.js";

const definitions = [
  {
    id: "greeting",
    name: "Greeting",
    type: "text" as const,
    default: "hello",
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("PluginSettingsPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pluginSettingsMocks.getPluginSettings.mockResolvedValue({ greeting: "hello" });
    pluginSettingsMocks.updatePluginSetting.mockResolvedValue(undefined);
  });

  it("shows read failure without an endless loader and retries", async () => {
    pluginSettingsMocks.getPluginSettings
      .mockRejectedValueOnce(new Error("settings unavailable"))
      .mockResolvedValueOnce({ greeting: "recovered" });

    render(<PluginSettings pluginId="example" definitions={definitions} />);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Plugin settings could not be loaded");
    expect(screen.queryByText("Loading settings...")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry settings" }));
    expect(await screen.findByRole("textbox", { name: "Greeting" })).toHaveValue("recovered");
    expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(2);
  });

  it("retains a rejected user draft and retries the exact value", async () => {
    pluginSettingsMocks.updatePluginSetting
      .mockRejectedValueOnce(new Error("write failed"))
      .mockResolvedValueOnce(undefined);
    render(<PluginSettings pluginId="example" definitions={definitions} />);
    const input = await screen.findByRole("textbox", { name: "Greeting" });

    fireEvent.change(input, { target: { value: "my unsaved draft" } });

    expect(await screen.findByRole("alert")).toHaveTextContent("Your draft is retained");
    expect(input).toHaveValue("my unsaved draft");
    fireEvent.click(screen.getByRole("button", { name: "Retry Greeting" }));

    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(2));
    expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenNthCalledWith(
      2,
      "example",
      "greeting",
      "my unsaved draft",
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(input).toHaveValue("my unsaved draft");
  });

  it("fences stale setting loads across plugin A to B to A navigation", async () => {
    const olderA = deferred<Record<string, unknown>>();
    const staleB = deferred<Record<string, unknown>>();
    const currentA = deferred<Record<string, unknown>>();
    pluginSettingsMocks.getPluginSettings
      .mockImplementationOnce(() => olderA.promise)
      .mockImplementationOnce(() => staleB.promise)
      .mockImplementationOnce(() => currentA.promise);

    const view = render(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    await waitFor(() => expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(1));
    view.rerender(<PluginSettings pluginId="plugin-b" definitions={definitions} />);
    await waitFor(() => expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(2));
    view.rerender(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    await waitFor(() => expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(3));

    await act(async () => currentA.resolve({ greeting: "current A" }));
    expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("current A");
    await act(async () => olderA.resolve({ greeting: "stale A" }));
    await act(async () => staleB.reject(new Error("stale B failure")));

    expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("current A");
    expect(screen.queryByText("stale A")).not.toBeInTheDocument();
    expect(screen.queryByText("stale B failure")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("namespaces write settlement across plugin A to B to A navigation", async () => {
    const oldAWrite = deferred<void>();
    const currentAWrite = deferred<void>();
    pluginSettingsMocks.getPluginSettings
      .mockResolvedValueOnce({ greeting: "A initial" })
      .mockResolvedValueOnce({ greeting: "B value" })
      .mockResolvedValueOnce({ greeting: "A reloaded" });
    pluginSettingsMocks.updatePluginSetting
      .mockImplementationOnce(() => oldAWrite.promise)
      .mockImplementationOnce(() => currentAWrite.promise);

    const view = render(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    const input = await screen.findByRole("textbox", { name: "Greeting" });
    await waitFor(() => expect(input).toHaveValue("A initial"));
    fireEvent.change(input, { target: { value: "old A draft" } });

    view.rerender(<PluginSettings pluginId="plugin-b" definitions={definitions} />);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("B value"),
    );

    view.rerender(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("A reloaded"),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Greeting" }), {
      target: { value: "current A draft" },
    });
    expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(1);

    await act(async () => oldAWrite.resolve());
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("current A draft");
    expect(screen.getByText("Saving Greeting...")).toBeInTheDocument();

    await act(async () => currentAWrite.resolve());
    await waitFor(() => expect(screen.queryByText("Saving Greeting...")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("current A draft");
  });

  it("ignores a rejected old A write while the current A write remains queued", async () => {
    const oldAWrite = deferred<void>();
    const currentAWrite = deferred<void>();
    pluginSettingsMocks.getPluginSettings
      .mockResolvedValueOnce({ greeting: "A initial" })
      .mockResolvedValueOnce({ greeting: "B value" })
      .mockResolvedValueOnce({ greeting: "A reloaded" });
    pluginSettingsMocks.updatePluginSetting
      .mockImplementationOnce(() => oldAWrite.promise)
      .mockImplementationOnce(() => currentAWrite.promise);

    const view = render(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    const input = await screen.findByRole("textbox", { name: "Greeting" });
    fireEvent.change(input, { target: { value: "old A draft" } });
    view.rerender(<PluginSettings pluginId="plugin-b" definitions={definitions} />);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("B value"),
    );
    view.rerender(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("A reloaded"),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Greeting" }), {
      target: { value: "current A draft" },
    });

    await act(async () => oldAWrite.reject(new Error("old A failed")));
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("old A failed")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByText("Saving Greeting...")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("current A draft");

    await act(async () => currentAWrite.resolve());
    await waitFor(() => expect(screen.queryByText("Saving Greeting...")).not.toBeInTheDocument());
    expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("current A draft");
  });

  it("serializes rapid writes per key and never presents an older response as the saved draft", async () => {
    const firstWrite = deferred<void>();
    const secondWrite = deferred<void>();
    pluginSettingsMocks.updatePluginSetting
      .mockImplementationOnce(() => firstWrite.promise)
      .mockImplementationOnce(() => secondWrite.promise);
    render(<PluginSettings pluginId="example" definitions={definitions} />);
    const input = await screen.findByRole("textbox", { name: "Greeting" });

    fireEvent.change(input, { target: { value: "first" } });
    fireEvent.change(input, { target: { value: "latest" } });

    expect(input).toHaveValue("latest");
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(1));
    expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenNthCalledWith(
      1,
      "example",
      "greeting",
      "first",
    );

    await act(async () => firstWrite.resolve());
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(2));
    expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenNthCalledWith(
      2,
      "example",
      "greeting",
      "latest",
    );
    expect(input).toHaveValue("latest");
    expect(screen.getByText("Saving Greeting...")).toBeInTheDocument();

    await act(async () => secondWrite.resolve());
    await waitFor(() => expect(screen.queryByText("Saving Greeting...")).toBeNull());
    expect(input).toHaveValue("latest");
  });
});
