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
import { resetPluginSettingsPanelStateForTests } from "../../../src/ui/components/plugin-browser/plugin-settings-state.js";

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
    resetPluginSettingsPanelStateForTests();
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

  it("joins the same plugin load across A to B to A without accepting B settlement", async () => {
    const pendingA = deferred<Record<string, unknown>>();
    const pendingB = deferred<Record<string, unknown>>();
    pluginSettingsMocks.getPluginSettings
      .mockImplementationOnce(() => pendingA.promise)
      .mockImplementationOnce(() => pendingB.promise);

    const view = render(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    await waitFor(() => expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(1));
    view.rerender(<PluginSettings pluginId="plugin-b" definitions={definitions} />);
    await waitFor(() => expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(2));
    view.rerender(<PluginSettings pluginId="plugin-a" definitions={definitions} />);

    expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(2);
    await act(async () => pendingA.resolve({ greeting: "current A" }));
    expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("current A");

    await act(async () => pendingB.reject(new Error("B load failure")));
    expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("current A");
    expect(screen.queryByText("B load failure")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("preserves and keeps pending the original A draft across A to B to A navigation", async () => {
    const pendingAWrite = deferred<void>();
    pluginSettingsMocks.getPluginSettings
      .mockResolvedValueOnce({ greeting: "A initial" })
      .mockResolvedValueOnce({ greeting: "B value" });
    pluginSettingsMocks.updatePluginSetting.mockImplementationOnce(() => pendingAWrite.promise);

    const view = render(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    const input = await screen.findByRole("textbox", { name: "Greeting" });
    fireEvent.change(input, { target: { value: "A pending draft" } });
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(1));
    expect(input).toBeDisabled();

    view.rerender(<PluginSettings pluginId="plugin-b" definitions={definitions} />);
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "Greeting" })).toHaveValue("B value"),
    );
    view.rerender(<PluginSettings pluginId="plugin-a" definitions={definitions} />);

    const restoredA = screen.getByRole("textbox", { name: "Greeting" });
    expect(restoredA).toHaveValue("A pending draft");
    expect(restoredA).toBeDisabled();
    expect(screen.getByText("Saving Greeting...")).toBeInTheDocument();
    expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(2);

    await act(async () => pendingAWrite.resolve());
    await waitFor(() => expect(restoredA).toBeEnabled());
    expect(restoredA).toHaveValue("A pending draft");
    expect(screen.queryByText("Saving Greeting...")).not.toBeInTheDocument();
  });

  it("retains an original A rejection and ignores a settling B write after returning to A", async () => {
    const pendingAWrite = deferred<void>();
    const pendingBWrite = deferred<void>();
    pluginSettingsMocks.getPluginSettings
      .mockResolvedValueOnce({ greeting: "A initial" })
      .mockResolvedValueOnce({ greeting: "B initial" });
    pluginSettingsMocks.updatePluginSetting
      .mockImplementationOnce(() => pendingAWrite.promise)
      .mockImplementationOnce(() => pendingBWrite.promise);

    const view = render(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Greeting" }), {
      target: { value: "A rejected draft" },
    });
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(1));

    view.rerender(<PluginSettings pluginId="plugin-b" definitions={definitions} />);
    const inputB = await screen.findByRole("textbox", { name: "Greeting" });
    fireEvent.change(inputB, { target: { value: "B pending draft" } });
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(2));

    view.rerender(<PluginSettings pluginId="plugin-a" definitions={definitions} />);
    const inputA = screen.getByRole("textbox", { name: "Greeting" });
    expect(inputA).toHaveValue("A rejected draft");
    expect(inputA).toBeDisabled();

    await act(async () => pendingBWrite.reject(new Error("B write failed")));
    expect(screen.queryByText("B write failed")).not.toBeInTheDocument();
    expect(inputA).toBeDisabled();
    expect(screen.getByText("Saving Greeting...")).toBeInTheDocument();

    await act(async () => pendingAWrite.reject(new Error("A write failed")));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("A write failed");
    expect(inputA).toHaveValue("A rejected draft");
    expect(inputA).toBeEnabled();
  });

  it("keeps write settlement and control state namespaced per setting key", async () => {
    const greetingWrite = deferred<void>();
    const salutationWrite = deferred<void>();
    const twoDefinitions = [
      ...definitions,
      { id: "salutation", name: "Salutation", type: "text" as const, default: "hi" },
    ];
    pluginSettingsMocks.getPluginSettings.mockResolvedValueOnce({
      greeting: "hello",
      salutation: "hi",
    });
    pluginSettingsMocks.updatePluginSetting
      .mockImplementationOnce(() => greetingWrite.promise)
      .mockImplementationOnce(() => salutationWrite.promise);

    render(<PluginSettings pluginId="two-keys" definitions={twoDefinitions} />);
    const greeting = await screen.findByRole("textbox", { name: "Greeting" });
    const salutation = screen.getByRole("textbox", { name: "Salutation" });
    fireEvent.change(greeting, { target: { value: "pending greeting" } });
    fireEvent.change(salutation, { target: { value: "pending salutation" } });
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(2));

    expect(greeting).toBeDisabled();
    expect(salutation).toBeDisabled();
    await act(async () => greetingWrite.resolve());
    await waitFor(() => expect(greeting).toBeEnabled());
    expect(salutation).toBeDisabled();
    expect(greeting).toHaveValue("pending greeting");

    await act(async () => salutationWrite.reject(new Error("salutation failed")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Salutation is not saved");
    expect(screen.getByRole("alert")).toHaveTextContent("salutation failed");
    expect(salutation).toBeEnabled();
    expect(salutation).toHaveValue("pending salutation");
    expect(greeting).toBeEnabled();
  });

  it("keeps a pending write and its controls joined across unmount and remount", async () => {
    const pendingWrite = deferred<void>();
    pluginSettingsMocks.updatePluginSetting.mockImplementationOnce(() => pendingWrite.promise);

    const first = render(<PluginSettings pluginId="remount-plugin" definitions={definitions} />);
    const firstInput = await screen.findByRole("textbox", { name: "Greeting" });
    fireEvent.change(firstInput, { target: { value: "surviving draft" } });
    await waitFor(() => expect(pluginSettingsMocks.updatePluginSetting).toHaveBeenCalledTimes(1));
    first.unmount();

    render(<PluginSettings pluginId="remount-plugin" definitions={definitions} />);
    const restored = screen.getByRole("textbox", { name: "Greeting" });
    expect(restored).toHaveValue("surviving draft");
    expect(restored).toBeDisabled();
    expect(screen.getByText("Saving Greeting...")).toBeInTheDocument();
    expect(pluginSettingsMocks.getPluginSettings).toHaveBeenCalledTimes(1);

    await act(async () => pendingWrite.resolve());
    await waitFor(() => expect(restored).toBeEnabled());
    expect(restored).toHaveValue("surviving draft");
  });
});
