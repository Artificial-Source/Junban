import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { FilterView } from "./FilterView";
import type { CatalogResponse } from "../api/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const workspace = vi.hoisted(() => ({
  catalog: null as CatalogResponse | null,
  catalogLoading: true,
  catalogError: null as string | null,
  refreshCatalog: vi.fn(),
}));
vi.mock("../context/WorkspaceContext", () => ({ useWorkspace: () => workspace }));

it("distinguishes loading and recoverable catalog failure from a confirmed missing filter", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () =>
    act(() =>
      root.render(
        <FilterView
          filterId="missing"
          onSelectTask={() => {}}
          selectedTaskId={null}
          onToggleTask={async () => true}
        />,
      ),
    );
  try {
    render();
    expect(host.querySelector('[role="status"]')?.textContent).toMatch(/Loading/);
    workspace.catalogLoading = false;
    workspace.catalogError = "Connection interrupted";
    render();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Connection interrupted");
    expect(host.textContent).not.toContain("deleted");
    act(() => host.querySelector("button")!.click());
    expect(workspace.refreshCatalog).toHaveBeenCalledOnce();
    workspace.catalogError = null;
    workspace.catalog = {
      projects: [],
      project_progress: [],
      sections: [],
      tags: [],
      templates: [],
      saved_filters: [],
      revision: 1,
    };
    render();
    expect(host.querySelector("h1")?.textContent).toBe("Filter not found");
  } finally {
    act(() => root.unmount());
  }
});
