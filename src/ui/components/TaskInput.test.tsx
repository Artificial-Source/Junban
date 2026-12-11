import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TaskInput } from "./TaskInput";
import { Inbox } from "../views/Inbox";
import { QuickAddModal } from "./QuickAddModal";
import { FormDraftProvider } from "../context/FormDrafts";
import type { MutationOperation } from "../hooks/useMutations";
import { ApiError } from "../api/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const parse = vi.fn();
const prepare = vi.fn();
const save = vi.fn();
const refreshTaskViews = vi.fn().mockResolvedValue(undefined);
let operations: Record<string, MutationOperation>;
let showGettingStarted: boolean;
const taskQuery = {
  tasks: [],
  loading: false,
  error: null as string | null,
  asOfDate: "2026-11-25",
  nextCursor: null,
  loadingMore: false,
};
vi.mock("../hooks/useViewTasks", () => ({
  useViewTasks: () => ({ ...taskQuery, reload: vi.fn(), loadMore: vi.fn() }),
}));
vi.mock("../hooks/useHierarchyActions", () => ({ useHierarchyActions: () => ({}) }));
vi.mock("../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/client")>()),
  parseQuickEntry: (...args: unknown[]) => parse(...args),
}));
vi.mock("../hooks/useTaskMutations", () => ({
  useTaskMutations: () => ({ prepareCapture: prepare }),
}));
vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    catalog: { projects: [], tags: [] },
    mutationOperations: operations,
    showGettingStarted,
    dismissGettingStarted: () => {
      showGettingStarted = false;
    },
    settings: { appearance: { theme: "light", accent: "#10b981" } },
    refreshTaskViews,
  }),
}));

let container: HTMLDivElement;
let root: Root;
let input: HTMLInputElement;

function render(children: React.ReactNode) {
  root.render(<FormDraftProvider>{children}</FormDraftProvider>);
}

function edit(text: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function submit() {
  container
    .querySelector("form")!
    .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  operations = { "create-1": { status: "outcome-unknown", canRetry: true } };
  showGettingStarted = false;
  act(() => render(createElement(TaskInput)));
  input = container.querySelector("input")!;
  parse.mockReset();
  save.mockReset().mockResolvedValue({ status: "confirmed" });
  prepare.mockReset().mockReturnValue({ save });
  taskQuery.loading = false;
  taskQuery.error = null;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

it("keeps the inline draft when first-run setup opens AI settings", async () => {
  showGettingStarted = true;
  const openAi = vi.fn();
  act(() => render(<TaskInput firstRun onOpenAiSettings={openAi} />));
  act(() => edit("Return library books"));
  const details = container.querySelector("details")!;
  act(() => {
    details.open = true;
    details.dispatchEvent(new Event("toggle"));
  });
  act(() => details.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await act(async () => details.querySelector<HTMLButtonElement>('button[type="submit"]')!.click());
  expect(openAi).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("Return library books");
  expect(document.activeElement).toBe(input);
  expect(save).not.toHaveBeenCalled();
});

it("shows pending metadata before submitting and restores all duplicate source words literally", async () => {
  parse.mockResolvedValue({
    title: "📚 Read",
    someday: false,
    tag_names: [],
    priority: 2,
    due_date: "2026-11-25",
    tokens: [
      { field: "priority", start: 8, end: 10 },
      { field: "due_date", start: 11, end: 19 },
      { field: "priority", start: 20, end: 22 },
    ],
  });
  act(() => edit("📚 Read p1 next Wed p2"));
  await act(async () => submit());
  expect(prepare).not.toHaveBeenCalled();
  const controls = Array.from(container.querySelectorAll("button"));
  const priority = controls.find((button) => button.textContent?.includes("P2"))!;
  expect(priority.type).toBe("button");
  act(() => priority.click());
  expect(input.value.slice(input.selectionStart!, input.selectionEnd!)).toBe("p2");
  const keep = controls.find((button) => button.getAttribute("aria-label")?.includes("p1"))!;
  act(() => keep.click());
  expect(input.value).toBe("📚 Read \\p1 next Wed \\p2");
  expect(document.activeElement).toBe(input);
  expect(save).not.toHaveBeenCalled();
});

it("adds an undated task to the owner's new day while Today still shows yesterday", async () => {
  act(() =>
    render(
      createElement(TaskInput, {
        origin: { name: "today" },
        todayDefault: true,
        ownerDate: "2026-11-25",
      }),
    ),
  );
  parse.mockResolvedValue({
    title: "Read",
    someday: false,
    tag_names: [],
    tokens: [],
    as_of_date: "2026-11-26",
  });
  act(() => edit("Read"));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(container.textContent).toContain(`Due ${new Date(2026, 10, 26).toLocaleDateString()}`);
  await act(async () => submit());
  expect(prepare.mock.calls[0]?.[0]).toEqual({
    input: "Read",
    today_default: true,
    expected_as_of_date: "2026-11-26",
  });
  expect(prepare.mock.calls[0]?.[2]).toBe("2026-11-26");
  expect(save).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("");
});

it("asks for a fresh look when the owner's day turns before the save lands", async () => {
  act(() => render(<TaskInput todayDefault ownerDate="2026-11-25" />));
  parse.mockResolvedValue({
    title: "Read",
    someday: false,
    tag_names: [],
    tokens: [],
    as_of_date: "2026-11-25",
  });
  save.mockResolvedValueOnce({
    status: "rejected",
    error: new ApiError("Validation failed", {
      status: 422,
      code: "validation_failed",
      retryable: false,
      requestId: "request-1",
      fields: { expected_as_of_date: "the owner's day has changed since it was reviewed" },
    }),
  });
  act(() => edit("Read"));
  await act(async () => submit());
  expect(input.value).toBe("Read");
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "The date changed before this was saved. Check the details, then press Enter or Add task again.",
  );
});

it("refreshes the unchanged Today preview when the owner's day changes in either direction", async () => {
  const showToday = (ownerDate: string) =>
    act(() => render(<TaskInput todayDefault ownerDate={ownerDate} />));
  let day = "2026-11-25";
  parse.mockImplementation(async () => ({
    title: "Read",
    someday: false,
    tag_names: [],
    tokens: [],
    as_of_date: day,
  }));
  showToday(day);
  act(() => edit("Read"));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  let release!: () => void;
  parse.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () =>
          resolve({
            title: "Read",
            someday: false,
            tag_names: [],
            tokens: [],
            as_of_date: "2026-11-25",
          });
      }),
  );
  act(submit);
  for (const tomorrowOrYesterday of ["2026-11-26", "2026-11-24"]) {
    day = tomorrowOrYesterday;
    showToday(day);
    await act(async () => release());
    expect(save).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(200));
    expect(container.textContent).toContain(
      `Due ${new Date(`${day}T12:00:00`).toLocaleDateString()}`,
    );
  }
  await act(async () => submit());
  expect(prepare.mock.calls[0]?.[0]).toEqual({
    input: "Read",
    today_default: true,
    expected_as_of_date: day,
  });
});

it("requires a fresh review if the owner zone changes while a timed draft is open", async () => {
  const parsed = {
    title: "Read",
    someday: false,
    tag_names: [],
    as_of_date: "2026-11-01",
    due_date: "2026-11-01",
    due_time: { time: "01:30:00", time_zone: "America/New_York" },
    tokens: [{ field: "due_date", start: 5, end: 15 }],
  };
  parse.mockResolvedValueOnce(parsed).mockResolvedValue({
    ...parsed,
    due_time: { time: "01:30:00", time_zone: "America/Chicago" },
  });
  act(() => edit("Read at 1:30 am"));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  expect(container.textContent).toContain("America/New_York");
  await act(async () => submit());
  expect(save).not.toHaveBeenCalled();
  expect(container.textContent).toContain("America/Chicago");
  await act(async () => submit());
  expect(prepare.mock.calls[0]?.[0]).toEqual({
    input: "Read at 1:30 am",
    expected_as_of_date: "2026-11-01",
  });
  expect(save).toHaveBeenCalledTimes(1);
});

it("does not parse or submit during text composition", async () => {
  parse.mockResolvedValue({ title: "買い物", someday: false, tag_names: [], tokens: [] });
  act(() => {
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    edit("買い物");
    submit();
  });
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(parse).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
  act(() => input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })));
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(parse).toHaveBeenCalledTimes(1);
});

it("keeps previous chips disabled and ignores an older reply after editing", async () => {
  let resolveOld!: (reply: unknown) => void;
  parse
    .mockResolvedValueOnce({
      title: "Read",
      someday: false,
      tag_names: [],
      priority: 2,
      tokens: [{ field: "priority", start: 5, end: 7 }],
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    )
    .mockResolvedValueOnce({ title: "New title", someday: false, tag_names: [], tokens: [] });
  act(() => edit("Read p2"));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  const p2 = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("P2"),
  )!;
  act(() => edit("First draft"));
  expect(p2.disabled).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(200));
  act(() => edit("New title"));
  await act(async () => vi.advanceTimersByTimeAsync(200));
  await act(async () => resolveOld({ title: "Stale title", someday: false, tag_names: [] }));
  await act(async () => submit());
  expect(prepare.mock.calls[0]?.[0].input).toBe("New title");
});

it("keeps an unconfirmed draft locked and replays without parsing or preparing again", async () => {
  parse.mockResolvedValue({ title: "Read", someday: false, tag_names: [], tokens: [] });
  save.mockResolvedValueOnce({ status: "unconfirmed", operationId: "create-1" });
  act(() => edit("Read"));
  await act(async () => submit());
  expect(input.value).toBe("Read");
  expect(input.readOnly).toBe(true);
  const checkList = [...container.querySelectorAll("button")].find(
    (btn) => btn.textContent === "Check the list",
  )!;
  await act(async () => checkList.click());
  expect(refreshTaskViews).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("Read");
  expect(input.readOnly).toBe(true);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Couldn’t confirm the save",
  );
  await act(async () => submit());
  expect(save).toHaveBeenCalledTimes(2);
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(parse).toHaveBeenCalledTimes(1);
  expect(input.value).toBe("");
});

it("reopens Quick Add with an editable draft after its retry expires; Enter starts a new save", async () => {
  const onClose = vi.fn();
  const show = (open: boolean) =>
    act(() => render(createElement(QuickAddModal, { open, onClose })));
  show(true);
  input = container.querySelector("input")!;
  parse.mockResolvedValue({ title: "Read", someday: false, tag_names: [], tokens: [] });
  save.mockResolvedValueOnce({ status: "unconfirmed", operationId: "create-1" });
  act(() => edit("Read"));
  await act(async () => submit());
  expect(input.readOnly).toBe(true);
  show(false);
  operations = {};
  show(true);
  expect(input.readOnly).toBe(false);
  expect(input.value).toBe("Read");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Check your list before adding again",
  );
  await act(async () => submit());
  expect(prepare).toHaveBeenCalledTimes(2);
  expect(input.value).toBe("");
});

it("keeps the same focused Inbox draft and retry across a failed task-list refresh", async () => {
  const props = {
    selectedTaskId: null,
    onSelectTask: vi.fn(),
    onToggleTask: vi.fn(),
    onOpenAiSettings: vi.fn(),
  };
  const renderInbox = () => act(() => render(createElement(Inbox, props)));
  renderInbox();
  input = container.querySelector("input")!;
  parse.mockResolvedValue({ title: "Read", someday: false, tag_names: [], tokens: [] });
  save.mockResolvedValueOnce({ status: "unconfirmed", operationId: "create-1" });
  act(() => {
    input.focus();
    edit("Read");
  });
  await act(async () => submit());

  taskQuery.loading = true;
  renderInbox();
  expect(container.textContent).toContain("Loading tasks…");
  expect(container.querySelector("input")).toBe(input);
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Read");

  taskQuery.loading = false;
  taskQuery.error = "Unavailable";
  renderInbox();
  expect(container.textContent).toContain("Could not load tasks: Unavailable");
  expect(container.textContent).toContain("Couldn’t confirm the save");
  expect(input.value).toBe("Read");
  await act(async () => submit());
  expect(input.value).toBe("");
  expect(save).toHaveBeenCalledTimes(2);
});

it("says why the first Enter did not save when it beat the details preview", async () => {
  parse.mockResolvedValue({
    title: "Buy milk",
    someday: false,
    tag_names: [],
    due_date: "2026-11-26",
    tokens: [{ field: "due_date", start: 9, end: 17 }],
  });
  // The region exists before the hint, so assistive technology announces the change.
  const status = container.querySelector('[role="status"][aria-live="polite"]')!;
  expect(status.textContent).toBe("");
  act(() => edit("Buy milk tomorrow"));
  await act(async () => submit());
  expect(save).not.toHaveBeenCalled();
  expect(status.textContent).toBe("Check the details, then press Enter or Add task again.");
  expect(input.getAttribute("aria-describedby")).toBe(status.firstElementChild!.id);

  await act(async () => submit());
  expect(save).toHaveBeenCalledTimes(1);
  expect(status.textContent).toBe("");
});
