/**
 * P2-A11Y-004: AddProjectModal Escape closes while not submitting.
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddProjectModal } from "./AddProjectModal";
import type { ProjectDto } from "../api/client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("../hooks/useFocusTrap", () => ({
  useFocusTrap: () => {},
}));

const { projects, patchProject } = vi.hoisted(() => ({
  projects: [] as ProjectDto[],
  patchProject: vi.fn(async () => ({})),
}));
vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({ catalog: { projects }, settings: null }),
}));

vi.mock("../hooks/useCatalogMutations", () => ({
  useCatalogMutations: () => ({
    createProject: vi.fn(async () => null),
    patchProject,
  }),
}));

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

describe("AddProjectModal Escape (P2-A11Y-004)", () => {
  it("closes on Escape when not submitting", async () => {
    const onClose = vi.fn();
    render(createElement(AddProjectModal, { open: true, onClose }));

    expect(container.querySelector('[role="dialog"]')).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("excludes descendants as parents and archives without replacing unrelated project fields", async () => {
    const project: ProjectDto = {
      id: "rail",
      name: "Rail",
      icon: "R",
      color: "#123456",
      favorite: true,
      archived: false,
      view: "list",
      sort_order: 0,
      created_at: "",
      updated_at: "",
    };
    projects.push(
      project,
      { ...project, id: "child", parent_id: "rail" },
      { ...project, id: "root", name: "Other root" },
    );
    try {
      render(<AddProjectModal open project={project} onClose={() => {}} />);
      const parent = container.querySelector("select")!;
      expect([...parent.options].map((option) => option.text)).toEqual(["No parent", "Other root"]);
      expect(container.querySelector<HTMLInputElement>('input[type="color"]')?.value).toBe(
        "#123456",
      );
      const archive = [...container.querySelectorAll("label")].find(
        (label) => label.textContent === "Archive project",
      )!;
      act(() => archive.querySelector("input")!.click());
      await act(async () =>
        container.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
      );
      expect(patchProject).toHaveBeenCalledWith("rail", { archived: true });
    } finally {
      projects.length = 0;
    }
  });

  it("renders nothing when closed", () => {
    render(createElement(AddProjectModal, { open: false, onClose: () => {} }));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });
});
