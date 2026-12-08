import { act, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { TaskDto } from "../api/client";
import { FormDraftProvider } from "../context/FormDrafts";
import { TaskMenuContext, TaskMenuOpenerContext, type TaskMenuTarget } from "../hooks/useTaskMenu";
import { OverdueSection } from "./OverdueSection";
import { TaskContextMenu } from "./TaskContextMenu";
import { TaskItem } from "./TaskItem";

// React 19 act() requires this flag outside @testing-library.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const patchTask = vi.fn();
const listTasks = vi.fn();

vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({ patchTask: (...args: unknown[]) => patchTask(...args) }),
}));
vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    catalog: null,
    settings: null,
    getMutationScope: () => "same-workspace",
    showToast: vi.fn(),
  }),
}));
vi.mock("../api/client", async () => ({
  ...(await vi.importActual<typeof import("../api/client")>("../api/client")),
  listTasks: (...args: unknown[]) => listTasks(...args),
}));

const task: TaskDto = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "Sand the shelf",
  description: "",
  status: "pending",
  someday: false,
  tag_ids: [],
  sort_order: 0,
  revision: 1,
  created_at: "2026-07-20T10:00:00Z",
  updated_at: "2026-07-20T10:00:00Z",
  due_date: "2026-07-21",
};
const onSelect = vi.fn();

/** The menu wiring the app shell gives every view. */
function Shell({ children }: { children: ReactElement }) {
  const [menu, setMenu] = useState<TaskMenuTarget | null>(null);
  return (
    <FormDraftProvider>
      <TaskMenuContext.Provider value={setMenu}>
        <TaskMenuOpenerContext.Provider value={menu?.opener ?? null}>
          {children}
          {menu && (
            <TaskContextMenu
              target={menu}
              onClose={() => setMenu(null)}
              onEdit={() => {}}
              onProject={() => {}}
            />
          )}
        </TaskMenuOpenerContext.Provider>
      </TaskMenuContext.Provider>
    </FormDraftProvider>
  );
}

let container: HTMLDivElement;
let root: Root;

function renderRow() {
  act(() => {
    root.render(
      <Shell>
        <TaskItem
          task={task}
          onToggle={async () => true}
          onSelect={onSelect}
          isSelected={false}
          todayKey="2026-07-23"
        />
      </Shell>,
    );
  });
}

function moreButton() {
  return container.querySelector<HTMLButtonElement>(
    'button[aria-label="More actions: Sand the shelf"]',
  )!;
}

function menu() {
  return container.querySelector("dialog");
}

function menuItem(label: string) {
  const item = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (entry) => entry.textContent === label,
  );
  if (!item) throw new Error(`Missing menu item: ${label}`);
  return item;
}

beforeEach(() => {
  // jsdom has a dialog element but no modal methods.
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

it("opens the task's menu from the row button and returns focus to it on Escape", () => {
  renderRow();
  const more = moreButton();
  expect(more.getAttribute("aria-haspopup")).toBe("menu");
  expect(more.getAttribute("aria-expanded")).toBe("false");

  act(() => more.click());
  expect(menu()?.getAttribute("aria-label")).toBe("Actions for Sand the shelf");
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(menuItem("Edit"));
  // The button opens the menu only; it must not also open the task's details.
  expect(onSelect).not.toHaveBeenCalled();

  act(() => {
    menu()!.dispatchEvent(new Event("cancel", { cancelable: true }));
  });
  expect(menu()).toBeNull();
  expect(more.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(more);
});

it("moves the due date from the row button's menu and returns focus to the button", async () => {
  listTasks.mockResolvedValue({
    tasks: [],
    revision: 1,
    as_of_date: "2026-07-23",
    next_cursor: null,
  });
  patchTask.mockResolvedValue(true);
  renderRow();
  const more = moreButton();

  act(() => more.click());
  act(() => menuItem("Due date").click());
  await act(async () => {
    menuItem("Tomorrow").click();
    // Let the mocked date lookup and save settle; React renders the closed menu when act ends.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(menu()).toBeNull();

  expect(patchTask).toHaveBeenCalledExactlyOnceWith(task.id, {
    due_date: "2026-07-24",
    due_time: null,
    expected_revision: 1,
  });
  expect(document.activeElement).toBe(more);
});

it("gives an overdue row the same button for its own task", () => {
  act(() => {
    root.render(
      <Shell>
        <OverdueSection
          tasks={[
            { ...task, id: "22222222-2222-4222-8222-222222222222", title: "Return the drill" },
          ]}
          onToggleTask={async () => true}
          onSelectTask={onSelect}
          onReschedule={() => {}}
          selectedTaskId={null}
        />
      </Shell>,
    );
  });
  const more = container.querySelector<HTMLButtonElement>(
    'button[aria-label="More actions: Return the drill"]',
  )!;

  act(() => more.click());
  expect(menu()?.getAttribute("aria-label")).toBe("Actions for Return the drill");
  expect(more.getAttribute("aria-expanded")).toBe("true");
  expect(onSelect).not.toHaveBeenCalled();
});
