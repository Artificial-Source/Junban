/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { ExtractTasksModal } from "./ExtractTasksModal";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
const { create, preview } = vi.hoisted(() => ({ create: vi.fn(), preview: vi.fn() }));
vi.mock(import("../api/client"), async (importOriginal) => ({
  ...(await importOriginal()),
  createTask: create,
  authenticatedJson: preview,
}));
vi.mock("../context/WorkspaceContext", () => ({
  useWorkspace: () => ({
    catalog: { projects: [{ id: "gallery", name: "Autumn exhibit" }] },
    getMutationScope: () => "scope",
    submitMutation: async (write: (id: string, epoch: string) => Promise<unknown>) => ({
      status: "confirmed",
      receipt: await write("operation", "epoch"),
    }),
  }),
}));
let host: HTMLDivElement;
let root: Root;
const close = vi.fn();
// jsdom has HTMLDialogElement but no top-layer implementation. Browser coverage
// opens the actual modal through the palette; here we exercise its review form.
beforeAll(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
});
afterAll(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});
beforeEach(async () => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  preview.mockResolvedValue([
    { title: "Send layouts", priority: 2 },
    { title: "Call supplier", priority: null },
  ]);
  await act(async () => root.render(<ExtractTasksModal onClose={close} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
function button(label: string) {
  return [...host.querySelectorAll("button")].find((b) => b.textContent === label)!;
}
async function fill(input: HTMLTextAreaElement | HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function review() {
  await fill(host.querySelector("textarea")!, "- Send layouts\n- Call supplier");
  await act(async () => button("Preview tasks").click());
}
it("creates only the selected task with its reviewed fields, without AI", async () => {
  await review();
  await act(async () => button("Deselect all").click());
  expect(button("Create 0 selected").disabled).toBe(true);
  await act(async () => button("Select all").click());
  await act(async () =>
    host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]!.click(),
  );
  await fill(host.querySelector<HTMLInputElement>('input[maxlength="500"]')!, "Send final layouts");
  const project = host.querySelector("select")!;
  await act(async () => {
    project.value = "gallery";
    project.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await fill(host.querySelector<HTMLInputElement>('input[type="date"]')!, "2027-03-05");
  const first = host.querySelectorAll<HTMLInputElement>("input:not([type])");
  await fill(first[1]!, "Reviewed notes");
  await act(async () => button("Create 1 selected").click());
  expect(create.mock.calls).toEqual([
    [
      {
        title: "Send final layouts",
        description: "Reviewed notes",
        priority: 2,
        due_date: "2027-03-05",
        project_id: "gallery",
      },
      "operation",
      "epoch",
    ],
  ]);
  expect(preview.mock.calls.map((c) => c[0])).toEqual(["/api/v1/tasks/extract-preview"]);
  expect(close).toHaveBeenCalledOnce();
});
it("cancelling the reviewed notes creates nothing", async () => {
  await review();
  await act(async () => button("Cancel").click());
  expect(close).toHaveBeenCalledOnce();
  expect(create).not.toHaveBeenCalled();
});
