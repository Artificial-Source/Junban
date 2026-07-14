import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("lucide-react", () => ({
  SlidersHorizontal: (props: any) => <svg data-testid="sliders-icon" {...props} />,
  Tag: (props: any) => <svg data-testid="tag-icon" {...props} />,
  ChevronDown: (props: any) => <svg data-testid="chevron-down" {...props} />,
  ChevronRight: (props: any) => <svg data-testid="chevron-right" {...props} />,
  Plus: (props: any) => <svg data-testid="plus-icon" {...props} />,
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

import { FiltersLabels } from "../../../src/ui/views/FiltersLabels.js";
import type { Task } from "../../../src/core/types.js";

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

  it("adds a filter when form is submitted", async () => {
    render(<FiltersLabels tasks={[]} onNavigateToFilter={onNavigateToFilter} />);
    fireEvent.click(await screen.findByText("Add filter"));

    fireEvent.change(screen.getByPlaceholderText("Filter name"), {
      target: { value: "High priority" },
    });
    fireEvent.change(screen.getByPlaceholderText("Query (e.g., p1, #work, overdue)"), {
      target: { value: "p1" },
    });
    fireEvent.click(screen.getByText("Add"));

    await waitFor(() => {
      expect(screen.getByText("High priority")).toBeTruthy();
      expect(mockSetAppSetting).toHaveBeenCalled();
    });
  });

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

    expect(await screen.findByRole("alert")).toHaveTextContent("draft list is retained");
    expect(screen.getByText("Draft filter")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry saving filters" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(mockSetAppSetting).toHaveBeenCalledTimes(2);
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
    const deleteFilter = screen.getByRole("button", {
      name: 'Delete filter "High priority"',
    });
    expect(openFilter).not.toContainElement(deleteFilter);
    expect(deleteFilter).toHaveClass("group-focus-within:opacity-100", "focus-visible:opacity-100");

    openFilter.focus();
    await user.keyboard("{Enter}");
    expect(onNavigateToFilter).toHaveBeenCalledWith("p1");

    deleteFilter.focus();
    await user.keyboard(" ");
    await waitFor(() => expect(deleteFilter).not.toBeInTheDocument());
    expect(mockSetAppSetting).toHaveBeenCalledTimes(1);

    const openLabel = screen.getByRole("button", { name: 'Open label "work"' });
    openLabel.focus();
    await user.keyboard(" ");
    expect(onNavigateToFilter).toHaveBeenLastCalledWith("#work");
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
