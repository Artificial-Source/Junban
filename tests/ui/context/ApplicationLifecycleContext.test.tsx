import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const retry = vi.fn<() => Promise<void>>();

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

vi.mock("../../../src/ui/api/direct-services.js", () => ({
  getServices: vi.fn(),
  requestApplicationShutdown: vi.fn(),
}));

vi.mock("../../../src/ui/api/helpers.js", () => ({
  useDirectServices: () => false,
}));

vi.mock("../../../src/ui/native-lifecycle.js", () => ({
  installNativeLifecycle: vi.fn().mockResolvedValue(undefined),
}));

import { ApplicationLifecycleProvider } from "../../../src/ui/context/ApplicationLifecycleContext.js";

describe("ApplicationLifecycleContext durability feedback", () => {
  beforeEach(() => {
    retry.mockReset();
    retry.mockResolvedValue(undefined);
  });

  it("renders and executes the retry action for a pending committed mutation", async () => {
    render(
      <ApplicationLifecycleProvider>
        <div>application</div>
      </ApplicationLifecycleProvider>,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent("junban:lifecycle-error", {
          detail: { message: "The change is pending on disk.", retry },
        }),
      );
    });

    expect(screen.getByRole("alert")).toHaveTextContent("The change is pending on disk.");
    await userEvent.click(screen.getByRole("button", { name: "Retry save" }));

    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("repairs scoped focus when focused A is synchronously replaced by B and recovered before commit", async () => {
    const retryFirst = vi.fn().mockResolvedValue(undefined);
    const retrySecond = vi.fn().mockResolvedValue(undefined);
    render(
      <ApplicationLifecycleProvider>
        <button type="button">Application fallback</button>
      </ApplicationLifecycleProvider>,
    );

    act(() => {
      window.dispatchEvent(
        new CustomEvent("junban:lifecycle-error", {
          detail: { message: "Failure A", retry: retryFirst },
        }),
      );
    });
    const firstRetry = screen.getByRole("button", { name: "Retry save" });
    firstRetry.focus();
    expect(firstRetry).toHaveFocus();

    // B updates the exact logical generation, but React never commits its
    // notice before recovery removes the still-rendered and focused A node.
    act(() => {
      window.dispatchEvent(
        new CustomEvent("junban:lifecycle-error", {
          detail: { message: "Failure B", retry: retrySecond },
        }),
      );
      window.dispatchEvent(new CustomEvent("junban:lifecycle-recovered"));
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Application fallback" })).toHaveFocus(),
    );
    expect(document.body).not.toHaveFocus();
    expect(retryFirst).not.toHaveBeenCalled();
    expect(retrySecond).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"] as const)(
    "carries focused A -> B -> C replacement to the exact newest retry when A %s settles",
    async (settlement) => {
      const user = userEvent.setup();
      const firstRetrySettlement = deferred<void>();
      const retryFirst = vi.fn(() => firstRetrySettlement.promise);
      const retrySecond = vi.fn().mockResolvedValue(undefined);
      const retryThird = vi.fn().mockResolvedValue(undefined);
      render(
        <ApplicationLifecycleProvider>
          <button type="button">Application fallback</button>
        </ApplicationLifecycleProvider>,
      );

      act(() => {
        window.dispatchEvent(
          new CustomEvent("junban:lifecycle-error", {
            detail: { message: "Failure A", retry: retryFirst },
          }),
        );
      });
      const firstAlert = screen.getByRole("alert");
      const firstGeneration = firstAlert.getAttribute("data-lifecycle-failure-generation");
      const firstRetry = screen.getByRole("button", { name: "Retry save" });
      await user.click(firstRetry);
      expect(retryFirst).toHaveBeenCalledTimes(1);
      expect(firstRetry).toHaveFocus();

      // B is intentionally never committed. The focused-notice transfer intent
      // must flow through it to C in this one React batch.
      act(() => {
        window.dispatchEvent(
          new CustomEvent("junban:lifecycle-error", {
            detail: { message: "Failure B", retry: retrySecond },
          }),
        );
        window.dispatchEvent(
          new CustomEvent("junban:lifecycle-error", {
            detail: { message: "Failure C", retry: retryThird },
          }),
        );
      });

      const newestAlert = screen.getByRole("alert");
      const newestRetry = screen.getByRole("button", { name: "Retry save" });
      expect(newestAlert).toHaveTextContent("Failure C");
      expect(newestAlert).not.toHaveAttribute("data-lifecycle-failure-generation", firstGeneration);
      expect(newestRetry).toBeEnabled();
      expect(newestRetry).toHaveFocus();
      expect(document.body).not.toHaveFocus();

      // Direct durability retries dispatch this event before their promise
      // resolves. It must remain scoped to A rather than clearing C.
      act(() => window.dispatchEvent(new CustomEvent("junban:lifecycle-recovered")));
      expect(screen.getByRole("alert")).toHaveTextContent("Failure C");
      expect(newestRetry).toHaveFocus();

      await act(async () => {
        if (settlement === "resolve") firstRetrySettlement.resolve();
        else firstRetrySettlement.reject(new Error("Failure A retry rejected"));
      });

      expect(screen.getByRole("alert")).toHaveTextContent("Failure C");
      expect(screen.getByRole("alert")).not.toHaveTextContent("Failure A retry rejected");
      expect(newestRetry).toBeEnabled();
      expect(newestRetry).toHaveFocus();
      expect(document.body).not.toHaveFocus();
      expect(retrySecond).not.toHaveBeenCalled();

      await user.click(newestRetry);
      expect(retryThird).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Application fallback" })).toHaveFocus(),
      );
      expect(document.body).not.toHaveFocus();
    },
  );
});
