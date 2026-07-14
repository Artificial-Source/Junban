import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Section, Task } from "../../../src/core/types.js";

let dragTarget = "section-1";
const activatorRef = vi.fn();
const dragKeyDown = vi.fn();

vi.mock("lucide-react", () => ({
  Calendar: (props: any) => <svg data-testid="calendar-icon" {...props} />,
  GripVertical: (props: any) => <svg data-testid="grip-icon" {...props} />,
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: (props: any) => (
    <div
      data-testid="dnd-context"
      data-instructions={props.accessibility?.screenReaderInstructions?.draggable}
    >
      <button
        type="button"
        data-testid="simulate-drag"
        onClick={() => props.onDragEnd?.({ active: { id: "task-1" }, over: { id: dragTarget } })}
      >
        Simulate drag
      </button>
      {props.children}
    </div>
  ),
  DragOverlay: ({ children }: any) => <div>{children}</div>,
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
  useDraggable: () => ({
    attributes: { tabIndex: 0, "aria-roledescription": "draggable" },
    listeners: { onKeyDown: dragKeyDown },
    setNodeRef: vi.fn(),
    setActivatorNodeRef: activatorRef,
    transform: null,
    isDragging: false,
  }),
  KeyboardCode: {
    Down: "ArrowDown",
    Right: "ArrowRight",
    Up: "ArrowUp",
    Left: "ArrowLeft",
  },
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  useSensor: (sensor: unknown, options?: unknown) => ({ sensor, options }),
  useSensors: (...sensors: unknown[]) => sensors,
}));

vi.mock("@dnd-kit/sortable", () => ({
  sortableKeyboardCoordinates: vi.fn(),
}));

vi.mock("../../../src/utils/color.js", () => ({
  hexToRgba: (hex: string, alpha: number) => `${hex}${alpha}`,
}));

import { Board } from "../../../src/ui/views/Board.js";
import { Matrix } from "../../../src/ui/views/Matrix.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "task-1",
    title: "Seeded accessible task",
    description: null,
    status: "pending",
    priority: 1,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: "project-1",
    recurrence: null,
    parentId: null,
    remindAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    dreadLevel: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

const project: Project = {
  id: "project-1",
  name: "Accessible project",
  color: "#3b82f6",
  icon: null,
  parentId: null,
  isFavorite: false,
  viewStyle: "board",
  sortOrder: 0,
  archived: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const section: Section = {
  id: "section-1",
  projectId: project.id,
  name: "Doing",
  sortOrder: 0,
  isCollapsed: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};

function applied(task = makeTask()) {
  return {
    state: "durably-acknowledged" as const,
    operation: "tasks.update" as const,
    committed: true as const,
    durablyAcknowledged: true as const,
    value: task,
  };
}

function assertTaskControls(title: string) {
  const move = screen.getByRole("button", { name: `Move task ${title}` });
  const complete = screen.getByRole("button", { name: new RegExp(`Complete task: ${title}`) });
  const open = screen.getByRole("button", { name: `Open task: ${title}` });
  expect(move.parentElement).toBe(complete.parentElement);
  expect(open.parentElement).toBe(complete.parentElement);
  expect(move.closest("article")).not.toHaveAttribute("onclick");
  for (const compact of [move, complete]) {
    expect(compact.className).toMatch(/h-6/);
    expect(compact.className).toMatch(/w-6/);
    expect(compact.className).toContain("focus-visible:ring-2");
  }
  expect(move.className).toContain("group-focus-within:opacity-100");
  expect(activatorRef).toHaveBeenCalledWith(move);
  fireEvent.keyDown(move, { key: " " });
  expect(dragKeyDown).toHaveBeenCalled();
  return { move, complete, open };
}

describe("Board accessibility and mutation leaves", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dragTarget = "section-1";
  });

  it("renders named sibling controls, keyboard instructions, and semantic columns", () => {
    const onSelect = vi.fn();
    render(
      <Board
        project={project}
        tasks={[makeTask()]}
        sections={[section]}
        onMoveTask={vi.fn().mockResolvedValue(applied())}
        onToggleTask={vi.fn().mockResolvedValue(applied())}
        onSelectTask={onSelect}
        selectedTaskId={null}
      />,
    );

    const controls = assertTaskControls("Seeded accessible task");
    const boardList = screen.getByRole("list", { name: "Tasks in No section" });
    expect(within(boardList).getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("region", { name: "No section board column" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Doing board column" })).toBeInTheDocument();
    expect(screen.getByTestId("dnd-context").dataset.instructions).toMatch(
      /press Space.*arrow keys/i,
    );
    fireEvent.click(controls.open);
    expect(onSelect).toHaveBeenCalledWith("task-1");
  });

  it("awaits and reports completion failure without duplicate activation", async () => {
    const save = deferred<{
      state: "failed";
      operation: "tasks.complete";
      committed: false;
      message: string;
      retryable: true;
    }>();
    const onToggle = vi.fn().mockReturnValue(save.promise);
    render(
      <Board
        project={project}
        tasks={[makeTask()]}
        sections={[section]}
        onMoveTask={vi.fn().mockResolvedValue(applied())}
        onToggleTask={onToggle}
        onSelectTask={vi.fn()}
        selectedTaskId={null}
      />,
    );
    const complete = screen.getByRole("button", { name: /Complete task: Seeded accessible task/ });

    fireEvent.click(complete);
    fireEvent.click(complete);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(complete).toBeDisabled();

    await act(async () =>
      save.resolve({
        state: "failed",
        operation: "tasks.complete",
        committed: false,
        message: "Board completion rejected",
        retryable: true,
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Board completion rejected");
    await waitFor(() => expect(complete).toHaveFocus());
  });

  it("awaits a move outcome, blocks a repeated drag end, and focuses retry on failure", async () => {
    const save = deferred<{
      state: "failed";
      operation: "tasks.update";
      committed: false;
      message: string;
      retryable: true;
    }>();
    const onMove = vi.fn().mockReturnValue(save.promise);
    render(
      <Board
        project={project}
        tasks={[makeTask()]}
        sections={[section]}
        onMoveTask={onMove}
        onToggleTask={vi.fn().mockResolvedValue(applied())}
        onSelectTask={vi.fn()}
        selectedTaskId={null}
      />,
    );
    fireEvent.click(screen.getByTestId("simulate-drag"));
    fireEvent.click(screen.getByTestId("simulate-drag"));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("task-1", "section-1");

    await act(async () =>
      save.resolve({
        state: "failed",
        operation: "tasks.update",
        committed: false,
        message: "Board move rejected",
        retryable: true,
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Board move rejected");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Move task Seeded accessible task" }),
      ).toHaveFocus(),
    );
  });
});

describe("Matrix accessibility and mutation leaves", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dragTarget = "q1";
  });

  it("renders four semantic quadrants with named keyboard, open, and completion controls", () => {
    const onSelect = vi.fn();
    render(
      <Matrix
        tasks={[makeTask({ priority: 3 })]}
        onToggleTask={vi.fn().mockResolvedValue(applied())}
        onSelectTask={onSelect}
        onUpdateTask={vi.fn().mockResolvedValue(applied())}
        selectedTaskId={null}
      />,
    );

    const controls = assertTaskControls("Seeded accessible task");
    const matrixList = screen.getByRole("list", { name: "Tasks in Eliminate" });
    expect(within(matrixList).getAllByRole("listitem")).toHaveLength(1);
    for (const quadrant of ["Do First", "Schedule", "Delegate", "Eliminate"]) {
      expect(screen.getByRole("region", { name: quadrant })).toBeInTheDocument();
    }
    expect(screen.getByTestId("dnd-context").dataset.instructions).toMatch(
      /press Space.*arrow keys/i,
    );
    fireEvent.click(controls.open);
    expect(onSelect).toHaveBeenCalledWith("task-1");
  });

  it("awaits matrix movement and exposes a local focused retry after rejection", async () => {
    const save = deferred<{
      state: "failed";
      operation: "tasks.update";
      committed: false;
      message: string;
      retryable: true;
    }>();
    const onUpdate = vi.fn().mockReturnValue(save.promise);
    render(
      <Matrix
        tasks={[makeTask({ priority: 3, dueDate: null })]}
        onToggleTask={vi.fn().mockResolvedValue(applied())}
        onSelectTask={vi.fn()}
        onUpdateTask={onUpdate}
        selectedTaskId={null}
      />,
    );

    fireEvent.click(screen.getByTestId("simulate-drag"));
    fireEvent.click(screen.getByTestId("simulate-drag"));
    expect(onUpdate).toHaveBeenCalledTimes(1);
    expect(onUpdate).toHaveBeenCalledWith(
      "task-1",
      expect.objectContaining({ priority: 1, dueDate: expect.any(String) }),
    );

    await act(async () =>
      save.resolve({
        state: "failed",
        operation: "tasks.update",
        committed: false,
        message: "Matrix move rejected",
        retryable: true,
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Matrix move rejected");
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Move task Seeded accessible task" }),
      ).toHaveFocus(),
    );
  });
});
