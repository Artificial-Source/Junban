import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const retry = vi.fn<() => Promise<void>>();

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
});
