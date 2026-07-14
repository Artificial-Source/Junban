import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Task } from "../../../src/core/types.js";

vi.mock("lucide-react", () => ({
  Dices: (props: any) => <svg data-testid="dices-icon" {...props} />,
  X: (props: any) => <svg data-testid="x-icon" {...props} />,
}));

const motionPreference = vi.hoisted(() => ({ reduced: false }));
vi.mock("../../../src/ui/components/useReducedMotion.js", () => ({
  useReducedMotion: () => motionPreference.reduced,
}));

import { buildJarPool, pickRandom, TaskJar } from "../../../src/ui/components/TaskJar.js";

function localDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const today = localDateKey(new Date());
const yesterday = localDateKey(new Date(Date.now() - 86400000));
const tomorrow = localDateKey(new Date(Date.now() + 86400000));

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Test task",
    status: "pending",
    priority: null,
    dueDate: `${today}T10:00:00.000Z`,
    dueTime: false,
    projectId: null,
    parentId: null,
    tags: [],
    sortOrder: 0,
    recurrence: null,
    description: null,
    completedAt: null,
    estimatedMinutes: null,
    actualMinutes: null,
    deadline: null,
    isSomeday: false,
    sectionId: null,
    createdAt: "2026-03-09T10:00:00.000Z",
    updatedAt: "2026-03-09T10:00:00.000Z",
    ...overrides,
  };
}

describe("TaskJar pool building", () => {
  it("includes pending tasks due today", () => {
    const tasks = [makeTask({ id: "a", dueDate: `${today}T10:00:00.000Z` })];
    const pool = buildJarPool(tasks);
    expect(pool.map((t) => t.id)).toEqual(["a"]);
  });

  it("includes overdue tasks", () => {
    const tasks = [makeTask({ id: "a", dueDate: `${yesterday}T10:00:00.000Z` })];
    const pool = buildJarPool(tasks);
    expect(pool.map((t) => t.id)).toEqual(["a"]);
  });

  it("excludes tasks due in the future", () => {
    const tasks = [makeTask({ id: "a", dueDate: `${tomorrow}T10:00:00.000Z` })];
    const pool = buildJarPool(tasks);
    expect(pool).toEqual([]);
  });

  it("excludes completed tasks", () => {
    const tasks = [makeTask({ id: "a", status: "completed", dueDate: `${today}T10:00:00.000Z` })];
    const pool = buildJarPool(tasks);
    expect(pool).toEqual([]);
  });

  it("excludes tasks with no due date", () => {
    const tasks = [makeTask({ id: "a", dueDate: null })];
    const pool = buildJarPool(tasks);
    expect(pool).toEqual([]);
  });

  it("returns empty for no tasks", () => {
    expect(buildJarPool([])).toEqual([]);
  });
});

describe("TaskJar dialog", () => {
  beforeEach(() => {
    motionPreference.reduced = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("focuses the close button and restores focus to the trigger", () => {
    render(<TaskJar tasks={[makeTask({ id: "jar-task" })]} onSelectTask={vi.fn()} />);

    const trigger = screen.getByLabelText("Pick a random task");
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole("dialog", { name: "Task Jar" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const close = screen.getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);

    fireEvent.click(close);
    expect(document.activeElement).toBe(trigger);
  });

  it("reveals the selected task immediately without scheduling animation timers for reduced motion", () => {
    motionPreference.reduced = true;
    vi.useFakeTimers();
    const schedule = vi.spyOn(globalThis, "setTimeout");
    render(
      <TaskJar
        tasks={[
          makeTask({ id: "jar-a", title: "First accessible task" }),
          makeTask({ id: "jar-b", title: "Second accessible task" }),
        ]}
        onSelectTask={vi.fn()}
      />,
    );

    schedule.mockClear();
    fireEvent.click(screen.getByLabelText("Pick a random task"));

    expect(screen.getByRole("button", { name: "Start This Task" })).toBeEnabled();
    expect(screen.getByText(/accessible task$/)).toBeInTheDocument();
    expect(screen.getByTestId("task-jar-selection")).not.toHaveClass("animate-pulse");
    expect(schedule.mock.calls.filter(([, delay]) => Number(delay) >= 80)).toEqual([]);
  });
});

describe("TaskJar random selection", () => {
  it("returns null for empty pool", () => {
    expect(pickRandom([])).toBeNull();
  });

  it("returns the only task for pool of 1", () => {
    const task = makeTask({ id: "only" });
    expect(pickRandom([task])?.id).toBe("only");
  });

  it("selects from the pool for 2+ tasks", () => {
    const pool = [makeTask({ id: "a" }), makeTask({ id: "b" }), makeTask({ id: "c" })];
    const result = pickRandom(pool);
    expect(result).not.toBeNull();
    expect(pool.some((t) => t.id === result!.id)).toBe(true);
  });

  it("can exclude the current task when shaking again", () => {
    const pool = [makeTask({ id: "a" }), makeTask({ id: "b" })];
    // With exclude, should always pick the other one
    const result = pickRandom(pool, "a");
    expect(result?.id).toBe("b");
  });

  it("falls back to the pool if all excluded", () => {
    const pool = [makeTask({ id: "a" })];
    // Excluding the only item falls back to pool[0]
    const result = pickRandom(pool, "a");
    expect(result?.id).toBe("a");
  });
});
