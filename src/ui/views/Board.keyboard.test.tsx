/**
 * P2-FE-008: board move grip opens a keyboard-operable column menu.
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import type { ProjectDto, SectionDto, TaskDto } from "../api/client";
import { Board, boardColumnOptions } from "./Board";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeTask(overrides: Partial<TaskDto> = {}): TaskDto {
  return {
    id: "task-1",
    title: "Card task",
    description: "",
    status: "pending",
    someday: false,
    tag_ids: [],
    sort_order: 0,
    revision: 1,
    created_at: "2026-07-23T10:00:00Z",
    updated_at: "2026-07-23T10:00:00Z",
    section_id: "sec-a",
    ...overrides,
  };
}

const project: ProjectDto = {
  id: "proj-1",
  name: "Board Project",
  color: "#3366ff",
  archived: false,
  favorite: false,
  sort_order: 0,
  view: "board",
  created_at: "2026-07-23T10:00:00Z",
  updated_at: "2026-07-23T10:00:00Z",
};

const sections: SectionDto[] = [
  {
    id: "sec-a",
    name: "Todo",
    project_id: "proj-1",
    collapsed: false,
    sort_order: 0,
    created_at: "2026-07-23T10:00:00Z",
    updated_at: "2026-07-23T10:00:00Z",
  },
  {
    id: "sec-b",
    name: "Doing",
    project_id: "proj-1",
    collapsed: false,
    sort_order: 1,
    created_at: "2026-07-23T10:00:00Z",
    updated_at: "2026-07-23T10:00:00Z",
  },
];

let container: HTMLDivElement;
let root: Root;

function render(ui: ReactElement) {
  act(() => {
    root.render(ui);
  });
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe("boardColumnOptions", () => {
  it("includes No Section plus every project section", () => {
    expect(boardColumnOptions(sections)).toEqual([
      { id: null, label: "No Section" },
      { id: "sec-a", label: "Todo" },
      { id: "sec-b", label: "Doing" },
    ]);
  });
});

describe("Board keyboard move menu (P2-FE-008)", () => {
  it("opens from the move control and commits a column choice with keyboard", async () => {
    const onMoveTask = vi.fn(async () => true);

    render(
      createElement(Board, {
        project,
        tasks: [makeTask()],
        sections,
        onMoveTask,
        onToggleTask: async () => true,
        onSelectTask: () => {},
        selectedTaskId: null,
      }),
    );

    const moveBtn = container.querySelector(
      'button[aria-label="Move task Card task"]',
    ) as HTMLButtonElement;
    expect(moveBtn).toBeTruthy();

    await act(async () => {
      moveBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    const menu = container.querySelector('[role="menu"]');
    expect(menu).toBeTruthy();
    expect(menu?.textContent).toContain("No Section");
    expect(menu?.textContent).toContain("Doing");
    expect(menu?.textContent).not.toContain("Todo");

    const doing = Array.from(container.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("Doing"),
    ) as HTMLButtonElement;
    expect(doing).toBeTruthy();

    await act(async () => {
      doing.click();
    });

    expect(onMoveTask).toHaveBeenCalledWith("task-1", "sec-b");
  });

  it.each(["before the receipt", "after the receipt", "after focus has moved on"])(
    "hands off move-menu focus when the empty destination renders %s",
    async (order) => {
      const task = makeTask();
      let acknowledge!: (success: boolean) => void;
      const receipt = new Promise<boolean>((resolve) => {
        acknowledge = resolve;
      });
      const onMoveTask = vi.fn(() => receipt);
      const renderBoard = (sectionId: string | null) => {
        render(
          <>
            <Board
              project={project}
              sections={sections}
              tasks={[{ ...task, section_id: sectionId }]}
              onMoveTask={onMoveTask}
              onToggleTask={async () => true}
              onSelectTask={() => {}}
              selectedTaskId={null}
            />
            <input aria-label="Next task" />
          </>,
        );
      };
      renderBoard("sec-a");
      fireEvent.click(screen.getByRole("button", { name: "Move task Card task" }));
      fireEvent.keyDown(screen.getByRole("menuitem", { name: "No Section" }), { key: "Enter" });
      expect(onMoveTask).toHaveBeenCalledWith(task.id, null);

      if (order === "before the receipt") renderBoard(null);
      await act(async () => acknowledge(true));
      if (order === "after focus has moved on") {
        const input = screen.getByRole("textbox", { name: "Next task" });
        input.focus();
        input.blur();
      }
      await new Promise<number>((resolve) => requestAnimationFrame(resolve));
      if (order !== "before the receipt") renderBoard(null);

      const destination = screen.getByRole("region", { name: "No Section board column" });
      const grip = within(destination).getByRole("button", { name: "Move task Card task" });
      expect(document.activeElement).toBe(
        order === "after focus has moved on" ? document.body : grip,
      );
    },
  );
});

it("does not move a cancelled drag's card when unrelated text is dropped on a column", () => {
  const onMoveTask = vi.fn(async () => true);
  render(
    <Board
      project={project}
      tasks={[makeTask()]}
      sections={sections}
      onMoveTask={onMoveTask}
      onToggleTask={async () => true}
      onSelectTask={() => {}}
      selectedTaskId={null}
    />,
  );
  const grip = screen.getByRole("button", { name: "Move task Card task" });
  const lane = screen.getByRole("region", { name: "Doing board column" });
  // jsdom lacks DataTransfer. Keep payloads separate just as native drag sessions do.
  const transfer = (entries: [string, string][] = []) => {
    const data = new Map(entries);
    return {
      get types() {
        return [...data.keys()];
      },
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
    };
  };
  const cancelled = transfer();
  fireEvent.dragStart(grip, { dataTransfer: cancelled });
  fireEvent.dragEnd(grip, { dataTransfer: cancelled });
  const text = transfer([["text/plain", "paste this note"]]);
  fireEvent.dragOver(lane, { dataTransfer: text });
  fireEvent.drop(lane, { dataTransfer: text });
  expect(onMoveTask).not.toHaveBeenCalled();

  const next = transfer();
  fireEvent.dragStart(grip, { dataTransfer: next });
  fireEvent.dragOver(lane, { dataTransfer: next });
  fireEvent.drop(lane, { dataTransfer: next });
  expect(onMoveTask.mock.calls).toEqual([["task-1", "sec-b"]]);
});
