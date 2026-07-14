import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const filterViewMocks = vi.hoisted(() => ({
  getAppSetting: vi.fn(),
}));

vi.mock("lucide-react", () => ({
  Filter: (props: any) => <svg data-testid="filter-icon" {...props} />,
}));

vi.mock("../../../src/ui/api/index.js", () => ({
  api: { getAppSetting: (...args: unknown[]) => filterViewMocks.getAppSetting(...args) },
}));

vi.mock("../../../src/ui/components/TaskList.js", () => ({
  TaskList: ({ tasks }: { tasks: unknown[] }) => <div data-testid="task-list">{tasks.length}</div>,
}));

import { FilterView } from "../../../src/ui/views/FilterView.js";

const baseProps = {
  filterId: "filter-1",
  tasks: [],
  onToggleTask: vi.fn(),
  onSelectTask: vi.fn(),
  selectedTaskId: null,
};

describe("FilterView saved-filter recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    filterViewMocks.getAppSetting.mockResolvedValue(null);
  });

  it("does not report not-found when the saved-filter read failed and offers retry", async () => {
    filterViewMocks.getAppSetting
      .mockRejectedValueOnce(new Error("filters unavailable"))
      .mockResolvedValueOnce(JSON.stringify([{ id: "filter-1", name: "Recovered", query: "p1" }]));

    render(<FilterView {...baseProps} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("filters unavailable");
    expect(screen.queryByText("Filter not found.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Retry filter" }));
    expect(await screen.findByText("Recovered")).toBeInTheDocument();
    expect(filterViewMocks.getAppSetting).toHaveBeenCalledTimes(2);
  });

  it("reports not-found only after a successful saved-filter read", async () => {
    render(<FilterView {...baseProps} />);
    expect(await screen.findByText("Filter not found.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
