/**
 * P2-A11Y-006: SearchModal combobox accessible name.
 */
import { createElement, Fragment } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { listTasks } from "../api/client";
import { SearchModal } from "./SearchModal";

vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({ catalog: { projects: [], tags: [], sections: [], templates: [] } }),
}));

vi.mock("../api/client", () => ({
  listTasks: vi.fn(async () => ({ tasks: [], revision: 1 })),
}));

afterEach(cleanup);

describe("SearchModal accessibility (P2-A11Y-006)", () => {
  it("labels the combobox and associates each search surface with its own results", () => {
    const props = { isOpen: true, onClose: () => {}, onSelectTask: () => {} };
    render(
      createElement(
        Fragment,
        null,
        createElement(SearchModal, props),
        createElement(SearchModal, { ...props, page: true }),
      ),
    );

    const comboboxes = screen.getAllByRole("combobox");
    const results = screen.getAllByRole("listbox");
    expect(comboboxes).toHaveLength(2);
    expect(results).toHaveLength(2);
    expect(results[0].id).not.toBe(results[1].id);
    for (const [index, combobox] of comboboxes.entries()) {
      expect(combobox.getAttribute("aria-label")).toBe("Search tasks");
      const controlledId = combobox.getAttribute("aria-controls");
      expect(controlledId).toBeTruthy();
      expect(document.getElementById(controlledId!)).toBe(results[index]);
    }
  });

  it.each(["{Enter}", " "])("clears the displayed query with %j on Clear search", async (key) => {
    const user = userEvent.setup();
    render(<SearchModal isOpen onClose={vi.fn()} onSelectTask={vi.fn()} />);
    const query = screen.getByRole<HTMLInputElement>("combobox", { name: "Search tasks" });
    await user.click(query);
    await user.paste("Unmatched invoice");
    await screen.findByText("No results found.");
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Clear search" }));
    await user.keyboard(key);
    expect(query.value).toBe("");
    expect(document.activeElement).toBe(query);
    expect(screen.queryByText("No results found.")).toBeNull();
  });

  it("retries a failed search with Enter without losing the query", async () => {
    const title = "Renew parking permit";
    vi.mocked(listTasks).mockRejectedValueOnce(new Error("Connection interrupted"));
    vi.mocked(listTasks).mockImplementationOnce(async (params) => ({
      revision: 1,
      as_of_date: "2026-12-01",
      tasks:
        params?.search === title
          ? [
              {
                id: "11111111-1111-4111-8111-111111111111",
                title,
                description: "",
                revision: 1,
                status: "pending",
                sort_order: 0,
                someday: false,
                tag_ids: [],
                created_at: "2026-12-01T09:00:00Z",
                updated_at: "2026-12-01T09:00:00Z",
              },
            ]
          : [],
    }));
    const user = userEvent.setup();
    render(<SearchModal isOpen onClose={vi.fn()} onSelectTask={vi.fn()} />);
    const query = screen.getByRole<HTMLInputElement>("combobox", { name: "Search tasks" });
    await user.click(query);
    await user.paste(title);
    await screen.findByRole("alert");
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Retry" }));
    await user.keyboard("{Enter}");
    await screen.findByRole("option", { name: title });
    expect(query.value).toBe(title);
    expect(document.activeElement).toBe(query);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
