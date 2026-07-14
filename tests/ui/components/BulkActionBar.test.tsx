import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BulkActionBar } from "../../../src/ui/components/BulkActionBar.js";

const failed = {
  state: "failed" as const,
  operation: "tasks.bulkUpdate" as const,
  committed: false as const,
  message: "Bulk update rejected",
  retryable: true,
};

const applied = {
  state: "durably-acknowledged" as const,
  operation: "tasks.bulkUpdate" as const,
  committed: true as const,
  durablyAcknowledged: true as const,
  value: [],
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function props() {
  return {
    selectedCount: 2,
    onCompleteAll: vi.fn().mockResolvedValue(applied),
    onDeleteAll: vi.fn().mockResolvedValue(applied),
    onMoveToProject: vi.fn().mockResolvedValue(applied),
    onAddTag: vi.fn().mockResolvedValue(applied),
    onClear: vi.fn(),
    projects: [{ id: "p1", name: "Work" }] as any,
  };
}

function runAnimationFramesImmediately() {
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 1;
  });
}

async function resolveFailure(operation: ReturnType<typeof deferred<typeof failed>>) {
  await act(async () => {
    operation.resolve(failed);
    await operation.promise;
  });
}

async function rejectFailure(
  operation: ReturnType<typeof deferred<typeof failed>>,
  message: string,
) {
  await act(async () => {
    operation.reject(new Error(message));
    await operation.promise.catch(() => undefined);
  });
}

function moveFocusToBody(target: HTMLElement) {
  expect(target).toHaveFocus();
  document.body.tabIndex = -1;
  document.body.focus();
  document.body.removeAttribute("tabindex");
  expect(document.body).toHaveFocus();
}

describe("BulkActionBar mutation outcomes", () => {
  it("restores the exact move target after deferred rejection and throw on repeated runs", async () => {
    runAnimationFramesImmediately();
    const user = userEvent.setup();
    const rejectedMove = deferred<typeof failed>();
    const thrownMove = deferred<typeof failed>();
    const input = props();
    input.onMoveToProject
      .mockImplementationOnce(() => rejectedMove.promise)
      .mockImplementationOnce(() => thrownMove.promise);
    render(<BulkActionBar {...input} />);

    await user.click(screen.getByRole("button", { name: "Move" }));
    const project = screen.getByRole("button", { name: "Work" });
    await user.click(project);

    expect(project).toHaveFocus();
    expect(project).toBeDisabled();
    moveFocusToBody(project);
    await resolveFailure(rejectedMove);

    expect(screen.getByRole("alert")).toHaveTextContent("Bulk update rejected");
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(project).not.toBeDisabled();
    expect(project).toHaveFocus();

    await user.click(project);
    expect(project).toHaveFocus();
    expect(project).toBeDisabled();
    moveFocusToBody(project);
    await rejectFailure(thrownMove, "Move threw");

    expect(screen.getByRole("alert")).toHaveTextContent("Move threw");
    expect(screen.getByRole("button", { name: "Work" })).toBe(project);
    expect(project).not.toBeDisabled();
    expect(project).toHaveFocus();
    expect(input.onMoveToProject).toHaveBeenCalledTimes(2);
  });

  it("retains and refocuses the tag draft after deferred rejection and throw", async () => {
    runAnimationFramesImmediately();
    const user = userEvent.setup();
    const rejectedTag = deferred<typeof failed>();
    const thrownTag = deferred<typeof failed>();
    const input = props();
    input.onAddTag
      .mockImplementationOnce(() => rejectedTag.promise)
      .mockImplementationOnce(() => thrownTag.promise);
    render(<BulkActionBar {...input} />);

    await user.click(screen.getByRole("button", { name: "Tag" }));
    const tagInput = screen.getByPlaceholderText("Tag name");
    await user.type(tagInput, "important");
    expect(tagInput).toHaveFocus();
    await user.keyboard("{Enter}");

    expect(tagInput).toBeDisabled();
    fireEvent.submit(tagInput.closest("form")!);
    expect(input.onAddTag).toHaveBeenCalledTimes(1);
    moveFocusToBody(tagInput);
    await resolveFailure(rejectedTag);

    expect(screen.getByRole("alert")).toHaveTextContent("Bulk update rejected");
    expect(tagInput).toHaveValue("important");
    expect(tagInput).not.toBeDisabled();
    expect(tagInput).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(tagInput).toBeDisabled();
    moveFocusToBody(tagInput);
    await rejectFailure(thrownTag, "Tag threw");

    expect(screen.getByRole("alert")).toHaveTextContent("Tag threw");
    expect(tagInput).toHaveValue("important");
    expect(tagInput).not.toBeDisabled();
    expect(tagInput).toHaveFocus();
    expect(input.onAddTag).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["Complete", "onCompleteAll"],
    ["Delete", "onDeleteAll"],
  ] as const)(
    "restores the %s button after deferred rejection and throw",
    async (name, actionKey) => {
      runAnimationFramesImmediately();
      const user = userEvent.setup();
      const rejectedAction = deferred<typeof failed>();
      const thrownAction = deferred<typeof failed>();
      const input = props();
      input[actionKey]
        .mockImplementationOnce(() => rejectedAction.promise)
        .mockImplementationOnce(() => thrownAction.promise);
      render(<BulkActionBar {...input} />);

      const action = screen.getByRole("button", { name });
      await user.click(action);
      expect(action).toHaveFocus();
      expect(action).toBeDisabled();
      moveFocusToBody(action);
      await resolveFailure(rejectedAction);

      expect(screen.getByRole("alert")).toHaveTextContent("Bulk update rejected");
      expect(action).not.toBeDisabled();
      expect(action).toHaveFocus();

      await user.click(action);
      expect(action).toBeDisabled();
      moveFocusToBody(action);
      await rejectFailure(thrownAction, `${name} threw`);

      expect(screen.getByRole("alert")).toHaveTextContent(`${name} threw`);
      expect(action).not.toBeDisabled();
      expect(action).toHaveFocus();
      expect(input[actionKey]).toHaveBeenCalledTimes(2);
    },
  );

  it("does not focus a disconnected target when an action settles after unmount", async () => {
    runAnimationFramesImmediately();
    const user = userEvent.setup();
    const rejectedAction = deferred<typeof failed>();
    const input = props();
    input.onCompleteAll.mockImplementationOnce(() => rejectedAction.promise);
    const view = render(<BulkActionBar {...input} />);

    const complete = screen.getByRole("button", { name: "Complete" });
    await user.click(complete);
    moveFocusToBody(complete);
    const focus = vi.spyOn(complete, "focus");
    view.unmount();

    const fallback = document.createElement("button");
    document.body.append(fallback);
    fallback.focus();
    await resolveFailure(rejectedAction);

    expect(focus).not.toHaveBeenCalled();
    expect(fallback).toHaveFocus();
    fallback.remove();
  });

  it("does not focus a hidden rejection target", async () => {
    runAnimationFramesImmediately();
    const user = userEvent.setup();
    const rejectedMove = deferred<typeof failed>();
    const input = props();
    input.onMoveToProject.mockImplementationOnce(() => rejectedMove.promise);
    render(<BulkActionBar {...input} />);

    await user.click(screen.getByRole("button", { name: "Move" }));
    const project = screen.getByRole("button", { name: "Work" });
    await user.click(project);
    moveFocusToBody(project);
    const focus = vi.spyOn(project, "focus");
    project.hidden = true;
    const fallback = document.createElement("button");
    document.body.append(fallback);
    fallback.focus();

    await resolveFailure(rejectedMove);

    expect(screen.getByRole("alert")).toHaveTextContent("Bulk update rejected");
    expect(focus).not.toHaveBeenCalled();
    expect(fallback).toHaveFocus();
    fallback.remove();
  });

  it("does not focus or retain a target after an applied action", async () => {
    runAnimationFramesImmediately();
    const user = userEvent.setup();
    const appliedMove = deferred<typeof applied>();
    const input = props();
    input.onMoveToProject.mockImplementationOnce(() => appliedMove.promise);
    render(<BulkActionBar {...input} />);

    await user.click(screen.getByRole("button", { name: "Move" }));
    const project = screen.getByRole("button", { name: "Work" });
    await user.click(project);
    moveFocusToBody(project);
    const focus = vi.spyOn(project, "focus");
    const destination = document.createElement("button");
    document.body.append(destination);
    destination.focus();

    await act(async () => {
      appliedMove.resolve(applied);
      await appliedMove.promise;
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Work" })).not.toBeInTheDocument();
    expect(focus).not.toHaveBeenCalled();
    expect(destination).toHaveFocus();
    destination.remove();
  });
});
