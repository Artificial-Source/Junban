// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ErrorBoundary } from "../../components/ErrorBoundary";
import { clearFrontendErrors } from "../../lib/supportReport";
import { DiagnosticsTab } from "./DiagnosticsTab";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const getDiagnostics = vi.fn();
vi.mock("../../api/client", () => ({
  getDiagnostics: () => getDiagnostics(),
  clearDiagnostics: vi.fn(),
}));
vi.mock("../../context/WorkspaceContext", () => ({ useWorkspace: () => ({ showToast: vi.fn() }) }));

let container: HTMLDivElement;
let root: Root;
const writeText = vi.fn<(text: string) => Promise<void>>();
beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container, { onCaughtError: () => {} });
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  writeText.mockReset().mockResolvedValue(undefined);
  getDiagnostics.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearFrontendErrors();
  vi.unstubAllGlobals();
});

async function click(name: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (el) => el.textContent === name,
  );
  expect(button?.disabled, name).toBe(false);
  await act(async () => button!.click());
}

it("copies error categories and workspace counts without the exception or diagnostic payload", async () => {
  const secret = "Bearer fake-secret https://private.invalid/secret /home/private/Important task";
  function FailedPanel(): never {
    throw new Error(secret);
  }
  getDiagnostics.mockResolvedValue({
    counts: { tasks: 7, plugins: 1 },
    entries: [
      {
        code: "origin_mismatch",
        severity: "warning",
        timestamp: "2026-01-01T12:34:56Z",
        message: secret,
        request_id: secret,
      },
    ],
  });
  await act(async () =>
    root.render(
      <>
        <ErrorBoundary fallback={<p>Could not open panel</p>}>
          <FailedPanel />
        </ErrorBoundary>
        <DiagnosticsTab />
      </>,
    ),
  );
  expect(container.textContent).toContain("Could not open panel");
  expect(writeText).not.toHaveBeenCalled();
  await click("Copy report");
  const report = writeText.mock.calls[0][0];
  expect(report).toContain("error render_error");
  expect(report).toContain("warning origin_mismatch");
  expect(report).toContain("Tasks: 7\nInstalled plugins: 1");
  expect(report).not.toMatch(/Bearer|fake-secret|https:|private|Important task/);
  expect(container.textContent).toContain("Support report copied.");
});

it("offers the selected report when clipboard access is denied and labels unavailable server data", async () => {
  getDiagnostics.mockRejectedValue(new Error("private server failure"));
  writeText.mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
  await act(async () => root.render(<DiagnosticsTab />));
  await click("Copy report");
  const field = container.querySelector("textarea")!;
  expect(document.activeElement).toBe(field);
  expect(field.readOnly).toBe(true);
  expect(field.selectionStart).toBe(0);
  expect(field.selectionEnd).toBe(field.value.length);
  expect(field.value).toContain("Tasks: Unavailable\nInstalled plugins: Unavailable");
  expect(field.value).toContain("Server events\nUnavailable");
  expect(field.value).not.toContain("private server failure");
  expect(field.value).toBe(writeText.mock.calls[0][0]);
});
