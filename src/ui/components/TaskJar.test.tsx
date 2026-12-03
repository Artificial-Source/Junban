import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TaskJar } from "./TaskJar";

const readJar = vi.fn();
vi.mock("../api/client", () => ({ getTaskJar: () => readJar() }));
const select = vi.fn();
let root: Root;
let host: HTMLDivElement;
function button(name: string) {
  return [...host.querySelectorAll("button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === name,
  )!;
}
const press = (name: string) => act(async () => button(name).click());

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  readJar.mockReset();
  select.mockReset();
  act(() => root.render(<TaskJar onSelectTask={select} />));
  // jsdom has no top layer; native focus containment and dismissal run in Playwright.
  const dialog = host.querySelector("dialog")!;
  dialog.showModal = () => {
    dialog.open = true;
  };
  dialog.close = () => {
    dialog.open = false;
  };
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("explains an empty jar and opens the only candidate without offering a dead redraw", async () => {
  readJar
    .mockResolvedValueOnce({ tasks: [] })
    .mockResolvedValueOnce({ tasks: [{ id: "single", title: "Reserve the cargo bike" }] });
  await press("Pick a random task");
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Nothing due today!");
  expect(button("Start This Task")).toBeUndefined();
  await press("Close Task Jar");
  await press("Pick a random task");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Reserve the cargo bike");
  expect(button("Shake Again").disabled).toBe(true);
  await press("Start This Task");
  expect(select).toHaveBeenCalledWith("single");
  expect(host.querySelector("dialog")!.open).toBe(false);
});

it("retries a failed draw without reviving a pick from a dismissed dialog", async () => {
  let finish!: (value: unknown) => void;
  readJar
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ tasks: [{ id: "current", title: "Replace the bulb" }] });
  await press("Pick a random task");
  await press("Close Task Jar");
  await press("Pick a random task");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not load");
  await press("Retry");
  await act(async () => finish({ tasks: [{ id: "old", title: "Stale pick" }] }));
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Replace the bulb");
});

it("settles a shuffle when reduced motion is requested and skips motion on redraw", async () => {
  vi.useFakeTimers();
  const preference = { matches: false };
  vi.stubGlobal("matchMedia", () => preference);
  readJar.mockResolvedValue({
    tasks: [
      { id: "a", title: "Water the basil" },
      { id: "b", title: "Return the key" },
    ],
  });
  await press("Pick a random task");
  expect(button("Start This Task").disabled).toBe(true);
  preference.matches = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(button("Start This Task").disabled).toBe(false);
  const first = host.querySelector('[data-testid="task-jar-selection"]')!.textContent;
  await press("Shake Again");
  expect(button("Start This Task").disabled).toBe(false);
  expect(host.querySelector('[data-testid="task-jar-selection"]')!.textContent).not.toBe(first);
});
