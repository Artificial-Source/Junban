// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ApiError, captureTask } from "../api/client";
import { CaptureWindow } from "./CaptureWindow";

vi.mock(import("../api/client"), async (importOriginal) => ({
  ...(await importOriginal()),
  hasStoredToken: () => true,
  getSettings: async () => Promise.reject(new Error("No appearance settings")),
  captureTask: vi.fn(),
}));
vi.mock("./bridge", () => ({
  isDesktop: () => true,
  desktop: { readRecoveredCaptureDraft: async () => null },
}));

afterEach(() => {
  cleanup();
  vi.mocked(captureTask).mockReset();
});

function unavailable(code: string) {
  return new ApiError("Service unavailable", {
    status: 503,
    code,
    retryable: true,
    requestId: "r",
  });
}

async function submitDraft() {
  const user = userEvent.setup();
  render(<CaptureWindow />);
  const field = screen.getByRole<HTMLInputElement>("textbox", { name: "Task" });
  await user.type(field, "Pick up bread{Enter}");
  return { field, user };
}

it("keeps a refused capture editable and says it is safe to try again", async () => {
  vi.mocked(captureTask).mockRejectedValueOnce(unavailable("storage_busy"));
  const { field } = await submitDraft();
  expect(screen.getByRole("status").textContent).toMatch(
    /Junban is busy, so nothing was saved\. Try again/,
  );
  expect(field.value).toBe("Pick up bread");
  expect(field.readOnly).toBe(false);
});

it("keeps an unconfirmed capture and its operation ID when a replay is refused", async () => {
  vi.mocked(captureTask)
    .mockRejectedValueOnce(unavailable("storage_unavailable"))
    .mockRejectedValueOnce(unavailable("storage_busy"));
  const { field, user } = await submitDraft();
  const unconfirmed = "Save not confirmed. Retry to finish this task.";
  expect(screen.getByRole("status").textContent).toBe(unconfirmed);
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(screen.getByRole("status").textContent).toBe(unconfirmed);
  expect(field.value).toBe("Pick up bread");
  expect(field.readOnly).toBe(true);
  const [first, replay] = vi.mocked(captureTask).mock.calls;
  expect(first?.[1]).toBeTruthy();
  expect(replay).toEqual(first);
});
