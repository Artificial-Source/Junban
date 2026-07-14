import { useEffect, useState } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("lucide-react", () => ({
  SlidersHorizontal: (props: any) => <svg data-testid="sliders-icon" {...props} />,
  Tag: (props: any) => <svg data-testid="tag-icon" {...props} />,
  ChevronDown: (props: any) => <svg data-testid="chevron-down" {...props} />,
  ChevronRight: (props: any) => <svg data-testid="chevron-right" {...props} />,
  Plus: (props: any) => <svg data-testid="plus-icon" {...props} />,
  Pencil: (props: any) => <svg data-testid="pencil-icon" {...props} />,
  X: (props: any) => <svg data-testid="x-icon" {...props} />,
  Filter: (props: any) => <svg data-testid="filter-icon" {...props} />,
}));

const mockGetAppSetting = vi.fn();
const mockSetAppSetting = vi.fn();
const mockListTags = vi.fn();

vi.mock("../../../src/ui/api/index.js", () => ({
  api: {
    getAppSetting: (...args: any[]) => mockGetAppSetting(...args),
    setAppSetting: (...args: any[]) => mockSetAppSetting(...args),
    listTags: (...args: any[]) => mockListTags(...args),
  },
}));

import { PostCommitDurabilityError } from "../../../src/core/errors.js";
import { ApiError } from "../../../src/ui/api/helpers.js";
import {
  coordinateSavedFiltersMutation,
  getSavedFiltersCoordinatorState,
  resetSavedFiltersCoordinatorForTests,
  SAVED_FILTERS_CHANGED_EVENT,
  type SavedFilter,
} from "../../../src/ui/saved-filters.js";
import { FiltersLabels } from "../../../src/ui/views/FiltersLabels.js";
import type { Task } from "../../../src/core/types.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
}

function SavedFiltersSidebarProbe({ initial }: { initial: SavedFilter[] }) {
  const [filters, setFilters] = useState(initial);

  useEffect(() => {
    const handleChanged = (event: WindowEventMap[typeof SAVED_FILTERS_CHANGED_EVENT]) => {
      if (event.detail.snapshot !== null) setFilters(event.detail.snapshot);
    };
    window.addEventListener(SAVED_FILTERS_CHANGED_EVENT, handleChanged);
    return () => window.removeEventListener(SAVED_FILTERS_CHANGED_EVENT, handleChanged);
  }, []);

  return (
    <aside aria-label="Saved filter sidebar">
      {filters.map((filter) => (
        <span key={filter.id}>{filter.name}</span>
      ))}
    </aside>
  );
}

function makeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: "t1",
    title: "Test task",
    description: null,
    status: "pending",
    priority: null,
    dueDate: null,
    dueTime: false,
    completedAt: null,
    projectId: null,
    recurrence: null,
    parentId: null,
    remindAt: null,
    tags: [],
    sortOrder: 0,
    createdAt: "2026-02-20T10:00:00.000Z",
    updatedAt: "2026-02-20T10:00:00.000Z",
    ...overrides,
  };
}

describe("FiltersLabels", () => {
  const onNavigateToFilter = vi.fn();

  beforeEach(() => {
    resetSavedFiltersCoordinatorForTests();
    vi.clearAllMocks();
    mockGetAppSetting.mockResolvedValue(null);
    mockSetAppSetting.mockResolvedValue(undefined);
    mockListTags.mockResolvedValue([]);
  });

  it("renders the heading", () => {
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    expect(screen.getByText("Filters & Labels")).toBeTruthy();
  });

  it("shows empty filter message when no saved filters", async () => {
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    expect(await screen.findByText("Your list of filters will show up here.")).toBeTruthy();
  });

  it("distinguishes saved-filter read failure from an empty list and retries", async () => {
    mockGetAppSetting
      .mockRejectedValueOnce(new Error("filters unavailable"))
      .mockResolvedValueOnce(null);

    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Saved filters could not be loaded");
    expect(screen.queryByText("Your list of filters will show up here.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry filters" }));
    expect(await screen.findByText("Your list of filters will show up here.")).toBeInTheDocument();
  });

  it("shows empty label message only after a successful empty response", async () => {
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    expect(screen.getByText("Loading labels...")).toBeInTheDocument();
    expect(
      await screen.findByText("No labels yet. Labels are created when you add tags to tasks."),
    ).toBeTruthy();
  });

  it("shows a load failure instead of a false empty state and retries", async () => {
    mockListTags.mockRejectedValueOnce(new Error("tags unavailable")).mockResolvedValueOnce([]);

    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Labels could not be loaded");
    expect(
      screen.queryByText("No labels yet. Labels are created when you add tags to tasks."),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retry labels" }));
    expect(
      await screen.findByText("No labels yet. Labels are created when you add tags to tasks."),
    ).toBeInTheDocument();
  });

  it("shows tags loaded from API", async () => {
    mockListTags.mockResolvedValue([
      { id: "tag-1", name: "work", color: "#ff0000" },
      { id: "tag-2", name: "home", color: "" },
    ]);

    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    await waitFor(() => {
      expect(screen.getByText("work")).toBeTruthy();
      expect(screen.getByText("home")).toBeTruthy();
    });
  });

  it("shows tag counts for pending tasks", async () => {
    mockListTags.mockResolvedValue([{ id: "tag-1", name: "work", color: "#ff0000" }]);

    const tasks = [
      makeTask({
        id: "t1",
        tags: [{ id: "tag-1", name: "work", color: "#ff0000" }],
      }),
      makeTask({
        id: "t2",
        tags: [{ id: "tag-1", name: "work", color: "#ff0000" }],
      }),
    ];

    render(<FiltersLabels tasks={tasks} onNavigateToFilter={onNavigateToFilter} />);

    await waitFor(() => {
      expect(screen.getByText("2")).toBeTruthy();
    });
  });

  it("shows add filter form when Add filter button is clicked", async () => {
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    fireEvent.click(await screen.findByText("Add filter"));
    expect(screen.getByPlaceholderText("Filter name")).toBeTruthy();
  });

  it("adds a filter, publishes it to the sidebar, announces success, and focuses it", async () => {
    const user = userEvent.setup();
    render(
      <>
        <SavedFiltersSidebarProbe initial={[]} />
        <FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: "Add filter" }));
    await user.type(screen.getByRole("textbox", { name: "Filter name" }), "High priority");
    await user.type(screen.getByRole("textbox", { name: "Filter query" }), "p1");
    await user.click(screen.getByRole("button", { name: "Add" }));

    const destination = await screen.findByRole("button", {
      name: 'Open filter "High priority" (p1)',
    });
    await waitFor(() => expect(destination).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent('Added filter "High priority".');
    expect(
      within(screen.getByRole("complementary", { name: "Saved filter sidebar" })).getByText(
        "High priority",
      ),
    ).toBeInTheDocument();
    expect(mockSetAppSetting).toHaveBeenCalledTimes(1);
  });

  it.each(["cancel", "escape"])(
    "returns focus to Add filter when the add form closes by %s",
    async (closeMethod) => {
      const user = userEvent.setup();
      render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
      await user.click(await screen.findByRole("button", { name: "Add filter" }));

      if (closeMethod === "cancel") {
        await user.click(screen.getByRole("button", { name: "Cancel" }));
      } else {
        await user.keyboard("{Escape}");
      }

      await waitFor(() => expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus());
    },
  );

  it("retains and retries a filter draft after save failure", async () => {
    mockSetAppSetting
      .mockRejectedValueOnce(new Error("save unavailable"))
      .mockResolvedValueOnce(undefined);
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    fireEvent.click(await screen.findByText("Add filter"));
    fireEvent.change(screen.getByPlaceholderText("Filter name"), {
      target: { value: "Draft filter" },
    });
    fireEvent.change(screen.getByPlaceholderText("Query (e.g., p1, #work, overdue)"), {
      target: { value: "p1" },
    });
    fireEvent.click(screen.getByText("Add"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Your draft is retained");
    expect(screen.getByRole("alert")).toHaveTextContent("Draft filter");
    const retry = screen.getByRole("button", { name: "Retry saving filters" });
    await waitFor(() => expect(retry).toHaveFocus());
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: 'Open filter "Draft filter" (p1)' })).toHaveFocus(),
    );
    expect(mockSetAppSetting).toHaveBeenCalledTimes(2);
  });

  it("keeps the focused retry control mounted while retry is pending and deliberately refocuses it after failure", async () => {
    const user = userEvent.setup();
    const retrySave = deferred<void>();
    mockSetAppSetting
      .mockRejectedValueOnce(new Error("first failure"))
      .mockImplementationOnce(() => retrySave.promise);
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    await user.click(await screen.findByRole("button", { name: "Add filter" }));
    await user.type(screen.getByRole("textbox", { name: "Filter name" }), "Retry draft");
    await user.type(screen.getByRole("textbox", { name: "Filter query" }), "p1");
    await user.click(screen.getByRole("button", { name: "Add" }));

    const retry = await screen.findByRole("button", { name: "Retry saving filters" });
    await waitFor(() => expect(retry).toHaveFocus());
    await user.click(retry);
    expect(retry).toBeInTheDocument();
    expect(retry).toBeDisabled();
    expect(retry).toHaveFocus();
    expect(retry).toHaveAccessibleName("Retrying filter save…");

    await act(async () => retrySave.reject(new Error("retry failure")));
    const retryAgain = await screen.findByRole("button", { name: "Retry saving filters" });
    await waitFor(() => expect(retryAgain).toHaveFocus());
    expect(screen.getByRole("alert")).toHaveTextContent("retry failure");
  });

  it("clicking on a tag navigates to filter", async () => {
    mockListTags.mockResolvedValue([{ id: "tag-1", name: "work", color: "#ff0000" }]);

    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    await waitFor(() => {
      expect(screen.getByText("work")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("work"));
    expect(onNavigateToFilter).toHaveBeenCalledWith("#work");
  });

  it("exposes separate keyboard-operable filter, delete, and label controls", async () => {
    const user = userEvent.setup();
    mockGetAppSetting.mockResolvedValue(
      JSON.stringify([{ id: "filter-1", name: "High priority", query: "p1" }]),
    );
    mockListTags.mockResolvedValue([{ id: "tag-1", name: "work", color: "#ff0000" }]);

    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    const openFilter = await screen.findByRole("button", {
      name: 'Open filter "High priority" (p1)',
    });
    const editFilter = screen.getByRole("button", {
      name: 'Edit filter "High priority"',
    });
    const deleteFilter = screen.getByRole("button", {
      name: 'Delete filter "High priority"',
    });
    expect(openFilter).not.toContainElement(deleteFilter);
    for (const action of [editFilter, deleteFilter]) {
      expect(action).toHaveClass(
        "opacity-100",
        "sm:opacity-0",
        "sm:group-focus-within:opacity-100",
        "sm:focus-visible:opacity-100",
        "pointer-coarse:opacity-100",
      );
    }

    openFilter.focus();
    await user.keyboard("{Enter}");
    expect(onNavigateToFilter).toHaveBeenCalledWith("p1");

    deleteFilter.focus();
    await user.keyboard(" ");
    await waitFor(() => expect(deleteFilter).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent('Deleted filter "High priority".');
    expect(mockSetAppSetting).toHaveBeenCalledTimes(1);

    const openLabel = screen.getByRole("button", { name: 'Open label "work"' });
    openLabel.focus();
    await user.keyboard(" ");
    expect(onNavigateToFilter).toHaveBeenLastCalledWith("#work");
  });

  it.each([
    {
      position: "first",
      deletedName: "First filter",
      expectedName: 'Open filter "Second filter" (p2)',
    },
    {
      position: "middle",
      deletedName: "Second filter",
      expectedName: 'Open filter "Third filter" (p3)',
    },
    {
      position: "last",
      deletedName: "Third filter",
      expectedName: 'Open filter "Second filter" (p2)',
    },
  ])(
    "moves focus to the adjacent filter after deleting the $position item",
    async ({ deletedName, expectedName }) => {
      const user = userEvent.setup();
      mockGetAppSetting.mockResolvedValue(
        JSON.stringify([
          { id: "filter-1", name: "First filter", query: "p1" },
          { id: "filter-2", name: "Second filter", query: "p2" },
          { id: "filter-3", name: "Third filter", query: "p3" },
        ]),
      );
      render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

      const deleteFilter = await screen.findByRole("button", {
        name: `Delete filter "${deletedName}"`,
      });
      deleteFilter.focus();
      await user.keyboard(" ");

      await waitFor(() => expect(screen.getByRole("button", { name: expectedName })).toHaveFocus());
      expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
      expect(screen.getByRole("status")).toHaveAttribute("aria-atomic", "true");
      expect(screen.getByRole("status")).toHaveTextContent(`Deleted filter "${deletedName}".`);
      expect(onNavigateToFilter).not.toHaveBeenCalled();
    },
  );

  it("keeps the polite deletion announcement bounded for long filter names", async () => {
    const user = userEvent.setup();
    const longName = `Long ${"filter ".repeat(30)}`;
    mockGetAppSetting.mockResolvedValue(
      JSON.stringify([{ id: "filter-1", name: longName, query: "p1" }]),
    );
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    const deleteFilter = await screen.findByRole("button", {
      name: `Delete filter "${longName}"`,
    });
    deleteFilter.focus();
    await user.keyboard(" ");

    const status = screen.getByRole("status");
    await waitFor(() => expect(status).not.toHaveTextContent(longName));
    expect(status.textContent?.length).toBeLessThanOrEqual(100);
    expect(status).toHaveTextContent(/^Deleted filter "Long filter/);
  });

  it("retains the deleted filter, action focus, and retryable error when persistence fails", async () => {
    const user = userEvent.setup();
    mockGetAppSetting.mockResolvedValue(
      JSON.stringify([
        { id: "filter-1", name: "Keep me", query: "p1" },
        { id: "filter-2", name: "Next filter", query: "p2" },
      ]),
    );
    mockSetAppSetting.mockRejectedValueOnce(new Error("delete unavailable"));
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    const deleteFilter = await screen.findByRole("button", {
      name: 'Delete filter "Keep me"',
    });
    deleteFilter.focus();
    await user.keyboard(" ");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      'Filter "Keep me" was not deleted. delete unavailable',
    );
    expect(screen.getByRole("button", { name: 'Open filter "Keep me" (p1)' })).toBeInTheDocument();
    expect(deleteFilter).toBeInTheDocument();
    await waitFor(() => expect(deleteFilter).toHaveFocus());
    expect(onNavigateToFilter).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: 'Retry deleting filter "Keep me"' }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: 'Open filter "Next filter" (p2)' })).toHaveFocus(),
    );
    expect(screen.getByRole("status")).toHaveTextContent('Deleted filter "Keep me".');
    expect(mockSetAppSetting).toHaveBeenCalledTimes(2);
  });

  it.each([
    {
      transport: "direct",
      error: () =>
        new PostCommitDurabilityError(new Error("disk full"), vi.fn().mockResolvedValue(undefined)),
      guidance: "Use Retry save in the persistence alert",
    },
    {
      transport: "remote",
      error: () =>
        new ApiError(
          "server save pending",
          503,
          undefined,
          new Headers(),
          "POST_COMMIT_DURABILITY_FAILED",
          true,
          true,
        ),
      guidance: "Check server storage before refreshing",
    },
  ])(
    "treats a $transport post-commit delete error as applied without a domain retry",
    async ({ error, guidance }) => {
      const user = userEvent.setup();
      const filters = [
        { id: "filter-1", name: "Delete me", query: "p1" },
        { id: "filter-2", name: "Next filter", query: "p2" },
      ];
      mockGetAppSetting.mockResolvedValue(JSON.stringify(filters));
      mockSetAppSetting.mockRejectedValueOnce(error());

      render(
        <>
          <SavedFiltersSidebarProbe initial={filters} />
          <FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />
        </>,
      );

      const deleteFilter = await screen.findByRole("button", {
        name: 'Delete filter "Delete me"',
      });
      deleteFilter.focus();
      await user.keyboard(" ");

      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: 'Open filter "Delete me" (p1)' }),
        ).not.toBeInTheDocument(),
      );
      expect(
        within(screen.getByRole("complementary", { name: "Saved filter sidebar" })).queryByText(
          "Delete me",
        ),
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: 'Open filter "Next filter" (p2)' })).toHaveFocus();
      expect(screen.getByRole("status")).toHaveTextContent('Deleted filter "Delete me".');
      const pendingAlert = screen.getByRole("alert");
      expect(pendingAlert).toHaveTextContent(
        "The filter change was applied, but saving is still pending.",
      );
      expect(pendingAlert).toHaveTextContent(guidance);
      expect(
        screen.queryByRole("button", { name: 'Retry deleting filter "Delete me"' }),
      ).not.toBeInTheDocument();
      expect(mockSetAppSetting).toHaveBeenCalledTimes(1);
    },
  );

  it("moves focus to Add filter after a post-commit deletion removes the final filter", async () => {
    const user = userEvent.setup();
    const filters = [{ id: "filter-1", name: "Only filter", query: "p1" }];
    mockGetAppSetting.mockResolvedValue(JSON.stringify(filters));
    mockSetAppSetting.mockRejectedValueOnce(
      Object.assign(new Error("durability pending"), {
        code: "POST_COMMIT_DURABILITY_FAILED",
        committed: true,
        retryable: true,
      }),
    );

    render(
      <>
        <SavedFiltersSidebarProbe initial={filters} />
        <FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: 'Delete filter "Only filter"' }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Add filter" })).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent('Deleted filter "Only filter".');
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The filter change was applied, but saving is still pending",
    );
    expect(
      within(screen.getByRole("complementary", { name: "Saved filter sidebar" })).queryByText(
        "Only filter",
      ),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retry deleting/ })).not.toBeInTheDocument();
  });

  it("retains, sanitizes, and retries an add failure that settles after unmount", async () => {
    const user = userEvent.setup();
    const save = deferred<void>();
    mockSetAppSetting.mockImplementationOnce(() => save.promise);

    const { rerender } = render(
      <>
        <SavedFiltersSidebarProbe initial={[]} />
        <FiltersLabels key="first" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: "Add filter" }));
    await user.type(screen.getByRole("textbox", { name: "Filter name" }), "Unmounted draft");
    await user.type(screen.getByRole("textbox", { name: "Filter query" }), "p1");
    await user.click(screen.getByRole("button", { name: "Add" }));

    rerender(
      <>
        <SavedFiltersSidebarProbe initial={[]} />
        <FiltersLabels key="second" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await act(async () =>
      save.reject(
        new Error(
          `save https://user:secret@example.com/private?token=secret#fragment ${"x".repeat(300)}`,
        ),
      ),
    );

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Unmounted draft");
    expect(alert).not.toHaveTextContent("secret");
    const retained = getSavedFiltersCoordinatorState().retainedFailures[0];
    expect(retained.error.length).toBeLessThanOrEqual(240);
    expect(retained).toMatchObject({
      mutation: { kind: "add", filter: { name: "Unmounted draft", query: "p1" } },
      draft: { name: "Unmounted draft", query: "p1" },
      status: "retryable",
    });

    const sidebar = screen.getByRole("complementary", { name: "Saved filter sidebar" });
    expect(within(sidebar).queryByText("Unmounted draft")).not.toBeInTheDocument();
    const retry = screen.getByRole("button", { name: "Retry saving filters" });
    await waitFor(() => expect(retry).toHaveFocus());
    await user.click(retry);

    const destination = await screen.findByRole("button", {
      name: 'Open filter "Unmounted draft" (p1)',
    });
    await waitFor(() => expect(destination).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent('Added filter "Unmounted draft".');
    expect(within(sidebar).getByText("Unmounted draft")).toBeInTheDocument();
    expect(getSavedFiltersCoordinatorState().retainedFailures).toEqual([]);
    expect(mockSetAppSetting).toHaveBeenCalledTimes(2);
  });

  it("rehydrates and edits an update failure that settles after unmount", async () => {
    const user = userEvent.setup();
    const initialFilters = [{ id: "edit-me", name: "Original", query: "p1" }];
    const save = deferred<void>();
    mockGetAppSetting.mockResolvedValue(JSON.stringify(initialFilters));
    mockSetAppSetting.mockImplementationOnce(() => save.promise);

    const { rerender } = render(
      <>
        <SavedFiltersSidebarProbe initial={initialFilters} />
        <FiltersLabels key="first" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: 'Edit filter "Original"' }));
    const name = screen.getByRole("textbox", { name: "Filter name" });
    await user.clear(name);
    await user.type(name, "Deferred update");
    const query = screen.getByRole("textbox", { name: "Filter query" });
    await user.clear(query);
    await user.type(query, "p2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    rerender(
      <>
        <SavedFiltersSidebarProbe initial={initialFilters} />
        <FiltersLabels key="second" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await act(async () => save.reject(new Error("update unavailable after leaving")));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Deferred update");
    expect(
      within(screen.getByRole("complementary", { name: "Saved filter sidebar" })).getByText(
        "Original",
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Edit retained draft" }));
    const restoredName = screen.getByRole("textbox", { name: "Filter name" });
    expect(restoredName).toHaveValue("Deferred update");
    expect(screen.getByRole("textbox", { name: "Filter query" })).toHaveValue("p2");
    expect(restoredName).toHaveFocus();

    await user.clear(restoredName);
    await user.type(restoredName, "Edited after failure");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    const destination = await screen.findByRole("button", {
      name: 'Open filter "Edited after failure" (p2)',
    });
    await waitFor(() => expect(destination).toHaveFocus());
    expect(screen.getByRole("status")).toHaveTextContent('Updated filter "Edited after failure".');
    expect(
      within(screen.getByRole("complementary", { name: "Saved filter sidebar" })).getByText(
        "Edited after failure",
      ),
    ).toBeInTheDocument();
    expect(getSavedFiltersCoordinatorState().retainedFailures).toEqual([]);
  });

  it("merges only the failed update patch into the latest filter when editing recovery", async () => {
    const user = userEvent.setup();
    const initialFilters = [{ id: "edit-me", name: "Original", query: "p1" }];
    mockGetAppSetting.mockResolvedValue(JSON.stringify(initialFilters));
    mockSetAppSetting.mockRejectedValueOnce(new Error("query update unavailable"));

    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    await user.click(await screen.findByRole("button", { name: 'Edit filter "Original"' }));
    const query = screen.getByRole("textbox", { name: "Filter query" });
    await user.clear(query);
    await user.type(query, "p2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await screen.findByRole("alert");
    const failed = getSavedFiltersCoordinatorState().retainedFailures[0];
    expect(failed).toMatchObject({
      baseFilter: { id: "edit-me", name: "Original", query: "p1" },
      fieldPatch: { query: "p2" },
    });

    await act(async () => {
      await coordinateSavedFiltersMutation(
        { kind: "update", filterId: "edit-me", changes: { name: "Newer name" } },
        async () => undefined,
      );
    });

    await user.click(screen.getByRole("button", { name: "Edit retained draft" }));
    const restoredName = screen.getByRole("textbox", { name: "Filter name" });
    const restoredQuery = screen.getByRole("textbox", { name: "Filter query" });
    expect(restoredName).toHaveValue("Newer name");
    expect(restoredName).toBeDisabled();
    expect(restoredQuery).toHaveValue("p2");
    expect(restoredQuery).toHaveFocus();
    await user.clear(restoredQuery);
    await user.type(restoredQuery, "p4");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: 'Open filter "Newer name" (p4)' })).toHaveFocus(),
    );
    expect(JSON.parse(mockSetAppSetting.mock.calls.at(-1)?.[1] as string)).toEqual([
      { id: "edit-me", name: "Newer name", query: "p4" },
    ]);
  });

  it("retains and cancels a delete failure that settles after unmount", async () => {
    const user = userEvent.setup();
    const initialFilters = [{ id: "keep", name: "Keep after leaving", query: "p1" }];
    const save = deferred<void>();
    mockGetAppSetting.mockResolvedValue(JSON.stringify(initialFilters));
    mockSetAppSetting.mockImplementationOnce(() => save.promise);

    const { rerender } = render(
      <>
        <SavedFiltersSidebarProbe initial={initialFilters} />
        <FiltersLabels key="first" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(
      await screen.findByRole("button", { name: 'Delete filter "Keep after leaving"' }),
    );
    rerender(
      <>
        <SavedFiltersSidebarProbe initial={initialFilters} />
        <FiltersLabels key="second" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await act(async () => save.reject(new Error("delete unavailable after leaving")));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      'Filter "Keep after leaving" was not deleted',
    );
    expect(
      screen.getByRole("button", { name: 'Open filter "Keep after leaving" (p1)' }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("complementary", { name: "Saved filter sidebar" })).getByText(
        "Keep after leaving",
      ),
    ).toBeInTheDocument();
    const retry = screen.getByRole("button", {
      name: 'Retry deleting filter "Keep after leaving"',
    });
    await waitFor(() => expect(retry).toHaveFocus());

    await user.click(screen.getByRole("button", { name: "Cancel change" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: 'Delete filter "Keep after leaving"' }),
      ).toHaveFocus(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Discarded unsaved delete change");
    expect(getSavedFiltersCoordinatorState().retainedFailures).toEqual([]);
    expect(mockSetAppSetting).toHaveBeenCalledTimes(1);
  });

  it("keeps retry recovery busy across remount and refuses edit or cancel until settlement", async () => {
    const user = userEvent.setup();
    const initialFilters = [{ id: "retry-me", name: "Retry me", query: "p1" }];
    const retrySave = deferred<void>();
    mockGetAppSetting.mockResolvedValue(JSON.stringify(initialFilters));
    mockSetAppSetting
      .mockRejectedValueOnce(new Error("update unavailable"))
      .mockImplementationOnce(() => retrySave.promise);

    const { rerender } = render(
      <FiltersLabels key="first" tasks={[]} onNavigateToFilter={onNavigateToFilter} />,
    );
    await user.click(await screen.findByRole("button", { name: 'Edit filter "Retry me"' }));
    const query = screen.getByRole("textbox", { name: "Filter query" });
    await user.clear(query);
    await user.type(query, "p2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const retry = await screen.findByRole("button", { name: "Retry saving filters" });
    await user.click(retry);
    await waitFor(() => expect(mockSetAppSetting).toHaveBeenCalledTimes(2));

    rerender(<FiltersLabels key="second" tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    const retrying = await screen.findByRole("button", { name: "Retrying filter save…" });
    const edit = screen.getByRole("button", { name: "Edit retained draft" });
    const cancel = screen.getByRole("button", { name: "Cancel change" });
    for (const control of [retrying, edit, cancel]) {
      expect(control).toBeDisabled();
      expect(control).toHaveAttribute("aria-busy", "true");
    }
    fireEvent.click(edit);
    fireEvent.click(cancel);
    expect(screen.queryByRole("textbox", { name: "Filter name" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).not.toHaveTextContent("Discarded unsaved");
    expect(getSavedFiltersCoordinatorState()).toMatchObject({
      activeRetryGenerations: [expect.any(Number)],
      retainedFailures: [
        expect.objectContaining({ mutation: expect.objectContaining({ kind: "update" }) }),
      ],
    });

    await act(async () => retrySave.resolve());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: 'Open filter "Retry me" (p2)' })).toHaveFocus(),
    );
    expect(screen.queryByRole("button", { name: "Cancel change" })).not.toBeInTheDocument();
    expect(getSavedFiltersCoordinatorState()).toMatchObject({
      activeRetryGenerations: [],
      retainedFailures: [],
    });
  });

  it("announces an external conflicting mutation and repairs focused recovery", async () => {
    const user = userEvent.setup();
    const initialFilters = [{ id: "shared", name: "Shared filter", query: "p1" }];
    mockGetAppSetting.mockResolvedValue(JSON.stringify(initialFilters));
    mockSetAppSetting.mockRejectedValueOnce(new Error("update unavailable"));
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    await user.click(await screen.findByRole("button", { name: 'Edit filter "Shared filter"' }));
    const query = screen.getByRole("textbox", { name: "Filter query" });
    await user.clear(query);
    await user.type(query, "p2");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    const retry = await screen.findByRole("button", { name: "Retry saving filters" });
    await waitFor(() => expect(retry).toHaveFocus());

    await act(async () => {
      await coordinateSavedFiltersMutation(
        { kind: "update", filterId: "shared", changes: { query: "p3" } },
        async () => undefined,
      );
    });

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("newer change updated the same filter fields");
    expect(screen.queryByRole("button", { name: "Retry saving filters" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Edit retained draft" })).toHaveFocus(),
    );
    expect(
      screen.getByRole("button", { name: 'Open filter "Shared filter" (p3)' }),
    ).toBeInTheDocument();
  });

  it.each([
    ["Retry", "Retry saving filters"],
    ["Edit", "Edit retained draft"],
    ["Cancel", "Cancel change"],
  ])(
    "repairs focus when a reconciled failure removes its focused %s control",
    async (_control, accessibleName) => {
      const user = userEvent.setup();
      const initialFilters = [{ id: "shared", name: "Shared filter", query: "p1" }];
      mockGetAppSetting.mockResolvedValue(JSON.stringify(initialFilters));
      mockSetAppSetting.mockRejectedValueOnce(new Error("update unavailable"));
      render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

      await user.click(await screen.findByRole("button", { name: 'Edit filter "Shared filter"' }));
      const query = screen.getByRole("textbox", { name: "Filter query" });
      await user.clear(query);
      await user.type(query, "p2");
      await user.click(screen.getByRole("button", { name: "Save changes" }));
      const recoveryControl = await screen.findByRole("button", { name: accessibleName });
      recoveryControl.focus();
      expect(recoveryControl).toHaveFocus();

      await act(async () => {
        await coordinateSavedFiltersMutation(
          { kind: "update", filterId: "shared", changes: { query: "p2" } },
          async () => undefined,
        );
      });

      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: 'Open filter "Shared filter" (p2)' }),
        ).toHaveFocus(),
      );
      expect(screen.queryByRole("button", { name: accessibleName })).not.toBeInTheDocument();
    },
  );

  it("serializes an unmounted delete before a remounted semantic add without resurrecting data", async () => {
    const user = userEvent.setup();
    const initialFilters = [{ id: "filter-a", name: "Filter A", query: "p1" }];
    const deleteA = deferred<void>();
    const addB = deferred<void>();
    mockGetAppSetting.mockResolvedValue(JSON.stringify(initialFilters));
    mockSetAppSetting
      .mockImplementationOnce(() => deleteA.promise)
      .mockImplementationOnce(() => addB.promise);

    const { rerender } = render(
      <>
        <SavedFiltersSidebarProbe initial={initialFilters} />
        <FiltersLabels key="first" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: 'Delete filter "Filter A"' }));

    rerender(
      <>
        <SavedFiltersSidebarProbe initial={initialFilters} />
        <FiltersLabels key="second" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: "Add filter" }));
    await user.type(screen.getByRole("textbox", { name: "Filter name" }), "Filter B");
    await user.type(screen.getByRole("textbox", { name: "Filter query" }), "p2");
    await user.click(screen.getByRole("button", { name: "Add" }));

    // The server cannot observe the newer snapshot before the older commit settles.
    expect(mockSetAppSetting).toHaveBeenCalledTimes(1);
    await act(async () => deleteA.resolve());
    await waitFor(() => expect(mockSetAppSetting).toHaveBeenCalledTimes(2));
    const firstSerialized = mockSetAppSetting.mock.calls[0]?.[1] as string;
    const secondSerialized = mockSetAppSetting.mock.calls[1]?.[1] as string;
    expect(JSON.parse(firstSerialized)).toEqual([]);
    expect(JSON.parse(secondSerialized)).toEqual([
      expect.objectContaining({ name: "Filter B", query: "p2" }),
    ]);

    await act(async () => addB.resolve());
    const sidebar = screen.getByRole("complementary", { name: "Saved filter sidebar" });
    await waitFor(() => expect(within(sidebar).getByText("Filter B")).toBeInTheDocument());
    expect(within(sidebar).queryByText("Filter A")).not.toBeInTheDocument();
  });

  it("publishes an older applied mutation before a newer queued precommit failure", async () => {
    const user = userEvent.setup();
    const initialFilters = [{ id: "filter-a", name: "Filter A", query: "p1" }];
    const deleteA = deferred<void>();
    const addB = deferred<void>();
    mockGetAppSetting.mockResolvedValue(JSON.stringify(initialFilters));
    mockSetAppSetting
      .mockImplementationOnce(() => deleteA.promise)
      .mockImplementationOnce(() => addB.promise);

    const { rerender } = render(
      <>
        <SavedFiltersSidebarProbe initial={initialFilters} />
        <FiltersLabels key="first" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: 'Delete filter "Filter A"' }));

    rerender(
      <>
        <SavedFiltersSidebarProbe initial={initialFilters} />
        <FiltersLabels key="second" tasks={[]} onNavigateToFilter={onNavigateToFilter} />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: "Add filter" }));
    await user.type(screen.getByRole("textbox", { name: "Filter name" }), "Filter B");
    await user.type(screen.getByRole("textbox", { name: "Filter query" }), "p2");
    await user.click(screen.getByRole("button", { name: "Add" }));

    await act(async () => deleteA.resolve());
    const sidebar = screen.getByRole("complementary", { name: "Saved filter sidebar" });
    await waitFor(() => expect(within(sidebar).queryByText("Filter A")).not.toBeInTheDocument());
    await waitFor(() => expect(mockSetAppSetting).toHaveBeenCalledTimes(2));

    await act(async () => addB.reject(new Error("newest save failed")));
    expect(await screen.findByRole("alert")).toHaveTextContent("newest save failed");
    expect(within(sidebar).queryByText("Filter A")).not.toBeInTheDocument();
    expect(within(sidebar).queryByText("Filter B")).not.toBeInTheDocument();
    expect(getSavedFiltersCoordinatorState()).toMatchObject({
      latestRequestedGeneration: 2,
      latestAppliedGeneration: 1,
      snapshot: [],
    });
  });

  it("clears direct pending durability after the exact lifecycle retry is acknowledged", async () => {
    const user = userEvent.setup();
    const retryDurability = vi.fn().mockResolvedValue(undefined);
    const filters = [{ id: "filter-1", name: "Direct pending", query: "p1" }];
    mockGetAppSetting.mockResolvedValue(JSON.stringify(filters));
    mockSetAppSetting.mockRejectedValueOnce(
      new PostCommitDurabilityError(new Error("disk full"), retryDurability),
    );
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    await user.click(await screen.findByRole("button", { name: 'Delete filter "Direct pending"' }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Use Retry save");
    expect(getSavedFiltersCoordinatorState().currentDurability.state).toBe("persistence-pending");

    await retryDurability();
    act(() => window.dispatchEvent(new CustomEvent("junban:lifecycle-recovered")));

    await waitFor(() =>
      expect(
        screen.queryByText(/filter change was applied, but saving is still pending/i),
      ).toBeNull(),
    );
    expect(getSavedFiltersCoordinatorState()).toMatchObject({
      snapshot: [],
      currentDurability: { state: "durable" },
      pendingDurability: [],
    });
  });

  it("retains an exact fetch-mode pending snapshot and warning across management remount", async () => {
    const user = userEvent.setup();
    const filters = [{ id: "filter-1", name: "Remote pending", query: "p1" }];
    mockGetAppSetting.mockResolvedValue(JSON.stringify(filters));
    mockSetAppSetting.mockRejectedValueOnce(
      new ApiError(
        "server save pending",
        503,
        undefined,
        new Headers(),
        "POST_COMMIT_DURABILITY_FAILED",
        true,
        true,
      ),
    );

    const { rerender } = render(
      <FiltersLabels key="first" tasks={[]} onNavigateToFilter={onNavigateToFilter} />,
    );
    await user.click(await screen.findByRole("button", { name: 'Delete filter "Remote pending"' }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The exact applied filter list is retained",
    );

    rerender(<FiltersLabels key="second" tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    expect(
      screen.queryByRole("button", { name: 'Open filter "Remote pending" (p1)' }),
    ).not.toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Check server storage before refreshing; do not repeat",
    );
    expect(mockSetAppSetting).toHaveBeenCalledTimes(1);
    expect(getSavedFiltersCoordinatorState()).toMatchObject({
      snapshot: [],
      currentDurability: {
        state: "persistence-pending",
        recovery: "manual-guidance",
        serializedFilters: "[]",
      },
    });
  });

  it("labels every input revealed by the filter and label disclosures", async () => {
    const user = userEvent.setup();
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);

    await user.click(await screen.findByRole("button", { name: "Add filter" }));
    expect(screen.getByRole("textbox", { name: "Filter name" })).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Filter query" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Add label" }));
    expect(screen.getByRole("textbox", { name: "Label name" })).toBeInTheDocument();
  });

  it("exposes independent disclosure state and removes collapsed content from AT/tab order", async () => {
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    expect(await screen.findByText("Your list of filters will show up here.")).toBeTruthy();
    expect(
      await screen.findByText("No labels yet. Labels are created when you add tags to tasks."),
    ).toBeTruthy();

    const filtersToggle = screen.getByRole("button", { name: "My Filters" });
    const labelsToggle = screen.getByRole("button", { name: "Labels" });
    const filtersRegionId = filtersToggle.getAttribute("aria-controls");
    const labelsRegionId = labelsToggle.getAttribute("aria-controls");
    expect(filtersToggle).toHaveAttribute("aria-expanded", "true");
    expect(labelsToggle).toHaveAttribute("aria-expanded", "true");
    expect(filtersRegionId).toBeTruthy();
    expect(labelsRegionId).toBeTruthy();
    expect(document.getElementById(filtersRegionId!)).toBeInTheDocument();
    expect(document.getElementById(labelsRegionId!)).toBeInTheDocument();

    fireEvent.click(filtersToggle);
    expect(filtersToggle).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById(filtersRegionId!)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add filter" })).not.toBeInTheDocument();
    expect(document.getElementById(labelsRegionId!)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add label" })).toBeInTheDocument();

    fireEvent.click(labelsToggle);
    expect(labelsToggle).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById(labelsRegionId!)).toBeNull();
    expect(screen.queryByRole("button", { name: "Add label" })).not.toBeInTheDocument();

    fireEvent.click(filtersToggle);
    expect(filtersToggle).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(filtersRegionId!)).toBeInTheDocument();
  });
});
