/**
 * @vitest-environment jsdom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BulkActionBar } from "./BulkActionBar";
import type { TagDto } from "../api/client";

function tag(id: string, name: string): TagDto {
  return {
    id,
    name,
    color: "#8a2be2",
    created_at: "2026-07-28T00:00:00Z",
    updated_at: "2026-07-28T00:00:00Z",
  };
}

describe("BulkActionBar tag picker", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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

  it("sends the selected catalog tag UUID, never free text", async () => {
    const onAddTag = vi.fn(async () => true);

    await act(async () => {
      root.render(
        createElement(BulkActionBar, {
          selectedCount: 2,
          onComplete: async () => true,
          onDelete: async () => true,
          onMoveToProject: async () => true,
          onAddTag,
          onClear: () => undefined,
          projects: [],
          tags: [tag("11111111-1111-4111-8111-111111111111", "infra")],
        }),
      );
    });

    const open = container.querySelector('[aria-label="Add tag to selected tasks"]');
    expect(open).toBeTruthy();
    await act(async () => {
      (open as HTMLButtonElement).click();
    });

    const option = Array.from(container.querySelectorAll('[role="menuitem"]')).find((el) =>
      el.textContent?.includes("infra"),
    );
    expect(option).toBeTruthy();
    await act(async () => {
      (option as HTMLButtonElement).click();
    });

    expect(onAddTag).toHaveBeenCalledTimes(1);
    expect(onAddTag).toHaveBeenCalledWith("11111111-1111-4111-8111-111111111111");
    expect(container.querySelector('input[placeholder="Tag name"]')).toBeNull();
  });
});
