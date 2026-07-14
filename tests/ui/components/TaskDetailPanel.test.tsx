import { describe, it, expect, vi } from "vitest";
import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";

vi.mock("lucide-react", () => {
  const icon = (name: string) => (props: any) => <svg data-testid={`${name}-icon`} {...props} />;
  return {
    X: icon("x"),
    Trash2: icon("trash"),
    ArrowRight: icon("arrow-right"),
    ArrowLeft: icon("arrow-left"),
    ChevronDown: icon("chevron-down"),
    ChevronUp: icon("chevron-up"),
    MoreHorizontal: icon("more"),
    Maximize2: icon("maximize"),
    Inbox: icon("inbox"),
    MessageSquare: icon("message-square"),
    History: icon("history"),
    PlusCircle: icon("plus-circle"),
    CheckCircle2: icon("check-circle"),
    Pencil: icon("pencil"),
    Send: icon("send"),
    Link: icon("link"),
  };
});

vi.mock("../../../src/ui/components/chat/MarkdownMessage.js", () => ({
  MarkdownMessage: ({ content }: { content: string }) => (
    <div data-testid="markdown-preview">{content}</div>
  ),
}));

vi.mock("../../../src/ui/context/SettingsContext.js", () => ({
  useGeneralSettings: () => ({
    settings: { confirm_delete: "false", start_view: "inbox" },
    loaded: true,
    updateSetting: vi.fn(),
  }),
}));

vi.mock("../../../src/ui/components/SubtaskSection.js", () => ({
  SubtaskSection: () => <div data-testid="subtask-section" />,
}));

vi.mock("../../../src/ui/components/TaskMetadataSidebar.js", () => ({
  TaskMetadataSidebar: () => <div data-testid="metadata-sidebar" />,
}));

vi.mock("../../../src/ui/api/tasks.js", () => ({
  getTaskRelations: vi.fn().mockResolvedValue({ blocks: [], blockedBy: [] }),
  addTaskRelation: vi.fn().mockResolvedValue(undefined),
  removeTaskRelation: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../../../src/ui/components/ConfirmDialog.js", () => ({
  ConfirmDialog: (props: any) =>
    props.open ? (
      <div data-testid="confirm-dialog">
        <button onClick={props.onConfirm}>Confirm</button>
      </div>
    ) : null,
}));

import { TaskDetailPanel } from "../../../src/ui/components/TaskDetailPanel.js";
import { useRouting } from "../../../src/ui/hooks/useRouting.js";
import * as taskApi from "../../../src/ui/api/tasks.js";
import type { Task } from "../../../src/core/types.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function dispatchBeforeUnload(): Event {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Detail Task",
    description: "Some notes",
    status: "pending",
    priority: 2,
    dueDate: "2026-03-01T00:00:00.000Z",
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    tags: [{ id: "tag-1", name: "work", color: "#ff0000" }],
    sortOrder: 0,
    createdAt: "2026-02-20T10:00:00.000Z",
    updatedAt: "2026-02-20T10:00:00.000Z",
    ...overrides,
  };
}

describe("TaskDetailPanel", () => {
  const appliedTask = (task = makeTask()) => ({
    state: "durably-acknowledged" as const,
    operation: "tasks.update" as const,
    committed: true as const,
    durablyAcknowledged: true as const,
    value: task,
  });
  const defaultProps = {
    task: makeTask(),
    onUpdate: vi.fn().mockResolvedValue(appliedTask()),
    onDelete: vi.fn().mockResolvedValue({
      state: "durably-acknowledged" as const,
      operation: "tasks.delete" as const,
      committed: true as const,
      durablyAcknowledged: true as const,
      value: undefined,
    }),
    onClose: vi.fn(),
  };

  it("renders as a dialog", () => {
    render(<TaskDetailPanel {...defaultProps} />);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("focuses the title input and restores focus when unmounted", () => {
    const opener = document.createElement("button");
    opener.textContent = "Open task details";
    document.body.appendChild(opener);
    opener.focus();

    const { unmount } = render(<TaskDetailPanel {...defaultProps} />);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const titleInput = screen.getByDisplayValue("Detail Task");
    expect(titleInput.className).toContain("focus-visible:ring-2");
    expect(document.activeElement).toBe(titleInput);

    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("displays task title in editable input", () => {
    render(<TaskDetailPanel {...defaultProps} />);
    expect(screen.getByDisplayValue("Detail Task")).toBeTruthy();
  });

  it("displays description as markdown preview", () => {
    render(<TaskDetailPanel {...defaultProps} />);
    expect(screen.getByTestId("markdown-preview")).toBeTruthy();
    expect(screen.getByText("Some notes")).toBeTruthy();
  });

  it("calls onUpdate when title is changed and blurred", () => {
    const onUpdate = vi.fn();
    render(<TaskDetailPanel {...defaultProps} onUpdate={onUpdate} />);

    const input = screen.getByDisplayValue("Detail Task");
    fireEvent.change(input, { target: { value: "New Title" } });
    fireEvent.blur(input);

    expect(onUpdate).toHaveBeenCalledWith("t1", { title: "New Title" });
  });

  it("enters edit mode on click and calls onUpdate when description is changed and blurred", () => {
    const onUpdate = vi.fn();
    render(<TaskDetailPanel {...defaultProps} onUpdate={onUpdate} />);

    // Click the markdown preview to enter edit mode
    fireEvent.click(screen.getByTestId("markdown-preview"));

    const textarea = screen.getByDisplayValue("Some notes");
    fireEvent.change(textarea, { target: { value: "Updated notes" } });
    fireEvent.blur(textarea);

    expect(onUpdate).toHaveBeenCalledWith("t1", { description: "Updated notes" });
  });

  it("calls onClose when close button is clicked", () => {
    const onClose = vi.fn();
    render(<TaskDetailPanel {...defaultProps} onClose={onClose} />);

    fireEvent.click(screen.getByLabelText("Close task details"));
    expect(onClose).toHaveBeenCalled();
  });

  it("calls onClose when clicking the backdrop", () => {
    const onClose = vi.fn();
    render(<TaskDetailPanel {...defaultProps} onClose={onClose} />);

    fireEvent.click(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalled();
  });

  it("shows project name in breadcrumb", () => {
    render(<TaskDetailPanel {...defaultProps} projectName="Work" />);
    expect(screen.getByText("Work")).toBeTruthy();
  });

  it("shows Inbox in breadcrumb by default", () => {
    render(<TaskDetailPanel {...defaultProps} />);
    expect(screen.getByText("Inbox")).toBeTruthy();
  });

  it("shows more menu with delete option", () => {
    render(<TaskDetailPanel {...defaultProps} />);

    // Click more options button
    fireEvent.click(screen.getByTitle("More options"));
    expect(screen.getByText("Delete task")).toBeTruthy();
  });

  it("calls onDelete from more menu", () => {
    const onDelete = vi.fn();
    render(<TaskDetailPanel {...defaultProps} onDelete={onDelete} />);

    fireEvent.click(screen.getByTitle("More options"));
    fireEvent.click(screen.getByText("Delete task"));
    expect(onDelete).toHaveBeenCalledWith("t1");
  });

  it("shows comments and activity load failure with retry instead of false empty states", () => {
    const onRetryCommentsActivity = vi.fn();
    render(
      <TaskDetailPanel
        {...defaultProps}
        comments={[]}
        activity={[]}
        commentsActivityLoadState={{
          status: "error",
          hasData: false,
          error: "offline",
          scopeId: "t1",
        }}
        onRetryCommentsActivity={onRetryCommentsActivity}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Comments and activity could not be loaded",
    );
    expect(screen.queryByText("No comments yet.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry comments and activity" }));
    expect(onRetryCommentsActivity).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Activity" }));
    expect(screen.queryByText("No activity recorded.")).not.toBeInTheDocument();
  });

  it("retains last-known comments when their refresh fails", () => {
    render(
      <TaskDetailPanel
        {...defaultProps}
        comments={[
          {
            id: "comment-1",
            taskId: "t1",
            content: "Previously loaded comment",
            createdAt: "2026-02-20T10:00:00.000Z",
            updatedAt: "2026-02-20T10:00:00.000Z",
          },
        ]}
        activity={[]}
        commentsActivityLoadState={{
          status: "error",
          hasData: true,
          error: "offline",
          scopeId: "t1",
        }}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent("Showing the last known data");
    expect(screen.getByText("Previously loaded comment")).toBeInTheDocument();
    expect(screen.queryByText("No comments yet.")).not.toBeInTheDocument();
  });

  it("clears a submitted comment immediately without clearing a newer draft on success", async () => {
    const firstSave = deferred<void>();
    const onAddComment = vi.fn().mockReturnValue(firstSave.promise);
    render(
      <TaskDetailPanel {...defaultProps} comments={[]} activity={[]} onAddComment={onAddComment} />,
    );

    const input = screen.getByPlaceholderText("Add a comment...");
    fireEvent.change(input, { target: { value: "First comment" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    expect(onAddComment).toHaveBeenCalledWith("t1", "First comment");
    expect(input).toHaveValue("");

    fireEvent.change(input, { target: { value: "Second draft" } });
    await act(async () => firstSave.resolve());

    expect(input).toHaveValue("Second draft");
  });

  it("restores a failed submitted comment when there is no newer draft", async () => {
    const save = deferred<void>();
    const onAddComment = vi.fn().mockReturnValue(save.promise);
    render(
      <TaskDetailPanel {...defaultProps} comments={[]} activity={[]} onAddComment={onAddComment} />,
    );

    const input = screen.getByPlaceholderText("Add a comment...");
    fireEvent.change(input, { target: { value: "Keep this text" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    expect(input).toHaveValue("");

    save.reject(new Error("Disk save failed"));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Disk save failed"));
    expect(input).toHaveValue("Keep this text");
  });

  it("does not restore a failed comment over a newer draft", async () => {
    const save = deferred<void>();
    const onAddComment = vi.fn().mockReturnValue(save.promise);
    render(
      <TaskDetailPanel {...defaultProps} comments={[]} activity={[]} onAddComment={onAddComment} />,
    );

    const input = screen.getByPlaceholderText("Add a comment...");
    fireEvent.change(input, { target: { value: "Failed comment" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));
    fireEvent.change(input, { target: { value: "Newer draft" } });

    save.reject(new Error("Disk save failed"));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Disk save failed"));
    expect(input).toHaveValue("Newer draft");
  });

  it("submits a draft once when Enter and click happen in the same render", async () => {
    const save = deferred<void>();
    const onAddComment = vi.fn().mockReturnValue(save.promise);
    render(
      <TaskDetailPanel {...defaultProps} comments={[]} activity={[]} onAddComment={onAddComment} />,
    );

    const input = screen.getByPlaceholderText("Add a comment...");
    const button = screen.getByRole("button", { name: "Comment" });
    fireEvent.change(input, { target: { value: "Only once" } });

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, key: "Enter" }));
      button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    expect(onAddComment).toHaveBeenCalledTimes(1);
    expect(onAddComment).toHaveBeenCalledWith("t1", "Only once");
    await act(async () => save.resolve());
  });

  it("retains a rejected title and unsent comment across a same-task priority refresh", async () => {
    const onUpdate = vi.fn().mockResolvedValue({
      state: "failed",
      operation: "tasks.update",
      committed: false,
      message: "Title rejected",
      retryable: true,
    });
    const { rerender } = render(
      <TaskDetailPanel
        {...defaultProps}
        onUpdate={onUpdate}
        comments={[]}
        activity={[]}
        onAddComment={vi.fn()}
      />,
    );

    const title = screen.getByLabelText("Task title");
    fireEvent.change(title, { target: { value: "Keep failed title" } });
    fireEvent.blur(title);
    const comment = screen.getByPlaceholderText("Add a comment...");
    fireEvent.change(comment, { target: { value: "Keep unsent comment" } });
    expect(await screen.findByText("Title rejected")).toBeInTheDocument();

    rerender(
      <TaskDetailPanel
        {...defaultProps}
        task={makeTask({ priority: 3 })}
        onUpdate={onUpdate}
        comments={[]}
        activity={[]}
        onAddComment={vi.fn()}
      />,
    );

    expect(title).toHaveValue("Keep failed title");
    expect(comment).toHaveValue("Keep unsent comment");
    expect(screen.getByText("Title rejected")).toBeInTheDocument();
  });

  it("blocks close paths until a pending title save exposes its later failure", async () => {
    const save = deferred<ReturnType<typeof appliedTask>>();
    const onClose = vi.fn();
    const onNavigateNext = vi.fn();
    const onNavigatePrev = vi.fn();
    const onUpdate = vi.fn().mockReturnValue(save.promise);
    render(
      <TaskDetailPanel
        {...defaultProps}
        onUpdate={onUpdate}
        onClose={onClose}
        onNavigateNext={onNavigateNext}
        onNavigatePrev={onNavigatePrev}
        hasNext
        hasPrev
      />,
    );

    const title = screen.getByLabelText("Task title");
    fireEvent.change(title, { target: { value: "Pending title" } });
    fireEvent.blur(title);
    expect(dispatchBeforeUnload()).toHaveProperty("defaultPrevented", true);
    fireEvent.click(screen.getByLabelText("Close task details"));
    fireEvent.click(screen.getByRole("dialog", { name: "Task details" }));
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyDown(document, { key: "j" });
    fireEvent.keyDown(document, { key: "k" });

    expect(onClose).not.toHaveBeenCalled();
    expect(onNavigateNext).not.toHaveBeenCalled();
    expect(onNavigatePrev).not.toHaveBeenCalled();
    expect(screen.getByText(/Save in progress/)).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "Task details" })).toHaveAttribute(
      "aria-busy",
      "true",
    );

    await act(async () =>
      save.resolve({
        state: "failed",
        operation: "tasks.update",
        committed: false,
        message: "Late title failure",
        retryable: true,
      } as never),
    );

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("Late title failure")).toBeInTheDocument();
    await waitFor(() => expect(title).toHaveFocus());
    expect(dispatchBeforeUnload()).toHaveProperty("defaultPrevented", false);
  });

  it("blocks a real browser back popstate until the modal's deferred failure is visible", async () => {
    window.history.replaceState(null, "", "#/inbox");
    const save = deferred<ReturnType<typeof appliedTask>>();
    const onUpdate = vi.fn().mockReturnValue(save.promise);

    function RoutedDetail() {
      const routing = useRouting();
      return (
        <>
          <output data-testid="current-route">{routing.currentView}</output>
          <button type="button" onClick={() => routing.handleNavigate("today")}>
            Open today
          </button>
          <button type="button" onClick={() => routing.registerNavigationBlocker(() => false)}>
            Open idle focus mode
          </button>
          <TaskDetailPanel
            {...defaultProps}
            onUpdate={onUpdate}
            registerNavigationBlocker={routing.registerNavigationBlocker}
          />
        </>
      );
    }

    render(<RoutedDetail />);
    fireEvent.click(screen.getByRole("button", { name: "Open today" }));
    await waitFor(() => expect(window.location.hash).toBe("#/today"));

    const title = screen.getByLabelText("Task title");
    fireEvent.change(title, { target: { value: "Pending popstate title" } });
    fireEvent.blur(title);
    fireEvent.click(screen.getByRole("button", { name: "Open idle focus mode" }));
    window.history.back();

    await waitFor(() => expect(screen.getByText(/Save in progress/)).toBeInTheDocument());
    await waitFor(() => expect(window.location.hash).toBe("#/today"));
    expect(screen.getByTestId("current-route")).toHaveTextContent("today");
    expect(screen.getByRole("dialog", { name: "Task details" })).toBeInTheDocument();
    expect(title).toHaveValue("Pending popstate title");

    await act(async () =>
      save.resolve({
        state: "failed",
        operation: "tasks.update",
        committed: false,
        message: "Deferred popstate failure",
        retryable: true,
      } as never),
    );

    expect(screen.getByRole("dialog", { name: "Task details" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Deferred popstate failure");
    expect(title).toHaveValue("Pending popstate title");
  });

  it("shows task-scoped relation load failure and retries without a false empty state", async () => {
    vi.mocked(taskApi.getTaskRelations)
      .mockClear()
      .mockRejectedValueOnce(new Error("Relations offline"))
      .mockResolvedValueOnce({ blocks: [], blockedBy: [] });
    render(<TaskDetailPanel {...defaultProps} />);

    expect(await screen.findByText("Relations could not be loaded.")).toBeInTheDocument();
    expect(screen.queryByText("No relations.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry relations" }));
    expect(await screen.findByText("No relations.")).toBeInTheDocument();
    expect(taskApi.getTaskRelations).toHaveBeenCalledTimes(2);
  });

  it("renders SubtaskSection and MetadataSidebar", () => {
    render(<TaskDetailPanel {...defaultProps} />);
    expect(screen.getByTestId("subtask-section")).toBeTruthy();
    expect(screen.getByTestId("metadata-sidebar")).toBeTruthy();
  });

  it("shows prev/next navigation buttons", () => {
    render(
      <TaskDetailPanel
        {...defaultProps}
        onNavigatePrev={vi.fn()}
        onNavigateNext={vi.fn()}
        hasPrev={true}
        hasNext={true}
      />,
    );
    expect(screen.getByTitle("Previous task")).toBeTruthy();
    expect(screen.getByTitle("Next task")).toBeTruthy();
  });

  it("disables prev button when hasPrev is false", () => {
    render(
      <TaskDetailPanel
        {...defaultProps}
        onNavigatePrev={vi.fn()}
        onNavigateNext={vi.fn()}
        hasPrev={false}
        hasNext={true}
      />,
    );
    const prevBtn = screen.getByTitle("Previous task");
    expect(prevBtn.hasAttribute("disabled")).toBe(true);
  });

  it("calls onOpenFullPage when open full page button is clicked", () => {
    const onOpenFullPage = vi.fn();
    const onClose = vi.fn();
    render(<TaskDetailPanel {...defaultProps} onOpenFullPage={onOpenFullPage} onClose={onClose} />);

    fireEvent.click(screen.getByLabelText("Open full page"));
    expect(onOpenFullPage).toHaveBeenCalledWith("t1");
    expect(onClose).toHaveBeenCalled();
  });
});
