import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { clearErrorLog, getErrorLogEntries } from "../../../src/ui/errors/error-log.js";

const pluginViewMocks = vi.hoisted(() => ({
  getPluginViewContent: vi.fn().mockResolvedValue("text content"),
  executePluginCommand: vi.fn(),
  resolveBuiltinComponent: vi.fn(),
}));

vi.mock("../../../src/ui/api/index.js", () => ({ api: pluginViewMocks }));
vi.mock("../../../src/ui/context/builtin-views.js", () => ({
  resolveBuiltinComponent: (...args: unknown[]) => pluginViewMocks.resolveBuiltinComponent(...args),
}));

import { PluginView, PluginErrorBoundary } from "../../../src/ui/views/PluginView.js";
import type { ViewInfo } from "../../../src/ui/api/plugins.js";
import type { BuiltinPluginComponent } from "../../../src/ui/context/builtin-views.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  clearErrorLog();
  vi.useRealTimers();
});

describe("PluginView", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pluginViewMocks.getPluginViewContent.mockResolvedValue("text content");
    pluginViewMocks.executePluginCommand.mockResolvedValue(undefined);
    pluginViewMocks.resolveBuiltinComponent.mockResolvedValue(null);
  });

  it("should render text content by default", async () => {
    render(<PluginView viewId="test-view" />);
    // Text view fetches content asynchronously
    expect(await screen.findByText("text content")).toBeDefined();
  });

  it("shows an initial content error with local retry", async () => {
    pluginViewMocks.getPluginViewContent
      .mockRejectedValueOnce(new Error("content unavailable"))
      .mockResolvedValueOnce("recovered content");

    render(<PluginView viewId="recoverable-view" />);

    expect(await screen.findByRole("alert")).toHaveTextContent("content unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Retry plugin view" }));
    expect(await screen.findByText("recovered content")).toBeInTheDocument();
  });

  it("keeps last-known content on refresh failure and fences stale view responses", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    pluginViewMocks.getPluginViewContent
      .mockResolvedValueOnce("last known content")
      .mockRejectedValueOnce(new Error("refresh unavailable"));

    const view = render(<PluginView viewId="first-view" />);
    await waitFor(() => expect(screen.getByText("last known content")).toBeInTheDocument());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "could not be refreshed. Showing the last known content",
    );
    expect(screen.getByText("last known content")).toBeInTheDocument();

    const stale = deferred<string>();
    const current = deferred<string>();
    pluginViewMocks.getPluginViewContent
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => current.promise);
    view.rerender(<PluginView viewId="stale-view" />);
    view.rerender(<PluginView viewId="current-view" />);
    await act(async () => current.resolve("current content"));
    expect(screen.getByText("current content")).toBeInTheDocument();
    await act(async () => stale.resolve("stale content"));
    expect(screen.getByText("current content")).toBeInTheDocument();
    expect(screen.queryByText("stale content")).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("keeps the newest A view across A to B to A stale success and rejection", async () => {
    const olderA = deferred<string>();
    const staleB = deferred<string>();
    const currentA = deferred<string>();
    pluginViewMocks.getPluginViewContent
      .mockImplementationOnce(() => olderA.promise)
      .mockImplementationOnce(() => staleB.promise)
      .mockImplementationOnce(() => currentA.promise);

    const view = render(<PluginView viewId="view-a" />);
    await waitFor(() => expect(pluginViewMocks.getPluginViewContent).toHaveBeenCalledTimes(1));
    view.rerender(<PluginView viewId="view-b" />);
    await waitFor(() => expect(pluginViewMocks.getPluginViewContent).toHaveBeenCalledTimes(2));
    view.rerender(<PluginView viewId="view-a" />);
    await waitFor(() => expect(pluginViewMocks.getPluginViewContent).toHaveBeenCalledTimes(3));

    await act(async () => currentA.resolve("current A content"));
    expect(screen.getByText("current A content")).toBeInTheDocument();

    await act(async () => olderA.reject(new Error("stale A failure")));
    await act(async () => staleB.resolve("stale B content"));
    expect(screen.getByText("current A content")).toBeInTheDocument();
    expect(screen.queryByText("stale B content")).not.toBeInTheDocument();
    expect(screen.queryByText("stale A failure")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("cancels stale lazy-component retry loops across A to B to A", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const olderA = deferred<null>();
    const staleB = deferred<BuiltinPluginComponent>();
    const currentA = deferred<BuiltinPluginComponent>();
    pluginViewMocks.resolveBuiltinComponent
      .mockImplementationOnce(() => olderA.promise)
      .mockImplementationOnce(() => staleB.promise)
      .mockImplementationOnce(() => currentA.promise);
    const viewA: ViewInfo = {
      id: "react-a",
      name: "React A",
      icon: "component",
      slot: "tools",
      contentType: "react",
      pluginId: "plugin-a",
    };
    const viewB: ViewInfo = {
      ...viewA,
      id: "react-b",
      name: "React B",
      pluginId: "plugin-b",
    };

    const view = render(<PluginView viewId="react-a" viewInfo={viewA} />);
    await waitFor(() => expect(pluginViewMocks.resolveBuiltinComponent).toHaveBeenCalledTimes(1));
    view.rerender(<PluginView viewId="react-b" viewInfo={viewB} />);
    await waitFor(() => expect(pluginViewMocks.resolveBuiltinComponent).toHaveBeenCalledTimes(2));
    view.rerender(<PluginView viewId="react-a" viewInfo={viewA} />);
    await waitFor(() => expect(pluginViewMocks.resolveBuiltinComponent).toHaveBeenCalledTimes(3));

    await act(async () => currentA.resolve(() => <div>Current A component</div>));
    expect(screen.getByText("Current A component")).toBeInTheDocument();
    await act(async () => olderA.reject(new Error("stale component failure")));
    await act(async () => staleB.resolve(() => <div>Stale B component</div>));
    await act(async () => vi.advanceTimersByTimeAsync(1000));

    expect(screen.getByText("Current A component")).toBeInTheDocument();
    expect(screen.queryByText("Stale B component")).not.toBeInTheDocument();
    expect(screen.queryByText("stale component failure")).not.toBeInTheDocument();
    expect(pluginViewMocks.resolveBuiltinComponent).toHaveBeenCalledTimes(3);
  });

  it("turns invalid structured content into an error instead of an endless loader", async () => {
    pluginViewMocks.getPluginViewContent.mockResolvedValueOnce("not json");
    const viewInfo: ViewInfo = {
      id: "structured-view",
      name: "Structured",
      icon: "box",
      slot: "tools",
      contentType: "structured",
      pluginId: "structured-plugin",
    };

    render(<PluginView viewId="structured-view" viewInfo={viewInfo} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("invalid structured content");
    expect(screen.queryByText("Loading plugin view...")).not.toBeInTheDocument();
  });

  it("ends component loading in an error and supports local retry", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const viewInfo: ViewInfo = {
      id: "lazy-react-view",
      name: "Lazy React View",
      icon: "component",
      slot: "tools",
      contentType: "react",
      pluginId: "lazy-plugin",
    };
    render(<PluginView viewId="lazy-react-view" viewInfo={viewInfo} />);

    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(screen.getByRole("alert")).toHaveTextContent("component is not ready");
    expect(pluginViewMocks.resolveBuiltinComponent).toHaveBeenCalledTimes(3);

    pluginViewMocks.resolveBuiltinComponent.mockResolvedValueOnce(() => (
      <div>Recovered component</div>
    ));
    fireEvent.click(screen.getByRole("button", { name: "Retry plugin view" }));
    expect(await screen.findByText("Recovered component")).toBeInTheDocument();
  });

  it("should render React component when contentType is react", () => {
    const TestComponent = () => <div>React Plugin Content</div>;
    const viewInfo: ViewInfo = {
      id: "react-view",
      name: "React View",
      icon: "⚛️",
      slot: "tools",
      contentType: "react",
      pluginId: "test-plugin",
      component: TestComponent,
    };

    render(<PluginView viewId="react-view" viewInfo={viewInfo} />);
    expect(screen.getByText("React Plugin Content")).toBeDefined();
  });

  it("should wrap React component in ErrorBoundary", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const CrashingComponent = () => {
      throw new Error("Plugin crashed!");
    };
    const viewInfo: ViewInfo = {
      id: "crash-view",
      name: "Crashy",
      icon: "💥",
      slot: "tools",
      contentType: "react",
      pluginId: "crashy-plugin",
      component: CrashingComponent,
    };

    render(<PluginView viewId="crash-view" viewInfo={viewInfo} />);
    expect(screen.getByText("Plugin Error")).toBeDefined();
    expect(screen.getByText(/crashy-plugin/)).toBeDefined();
    expect(screen.getByText("Plugin crashed!")).toBeDefined();
    expect(getErrorLogEntries()[0]).toMatchObject({
      source: "plugin.crashy-plugin",
      message: "Plugin crashed!",
    });

    errorSpy.mockRestore();
  });
});

describe("PluginErrorBoundary", () => {
  it("should render children when no error", () => {
    render(
      <PluginErrorBoundary pluginId="test">
        <div>Safe Content</div>
      </PluginErrorBoundary>,
    );
    expect(screen.getByText("Safe Content")).toBeDefined();
  });

  it("should catch and display error from child", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const Bomb = () => {
      throw new Error("boom");
    };

    render(
      <PluginErrorBoundary pluginId="bomb-plugin">
        <Bomb />
      </PluginErrorBoundary>,
    );

    expect(screen.getByText("Plugin Error")).toBeDefined();
    expect(screen.getByText(/bomb-plugin/)).toBeDefined();
    expect(screen.getByText("boom")).toBeDefined();
    expect(getErrorLogEntries()[0]).toMatchObject({
      source: "plugin.bomb-plugin",
      message: "boom",
    });

    errorSpy.mockRestore();
  });
});
