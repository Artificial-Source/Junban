// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  buildSupportReport,
  clearFrontendErrors,
  getFrontendErrors,
  recordFrontendError,
} from "./supportReport";

const privateText =
  "Bearer private-token https://private.test/?key=private /home/private/task Lost task title";

afterEach(() => {
  clearFrontendErrors();
  vi.useRealTimers();
});

it("keeps only the latest frontend failures and never copies free-form server fields", () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 0, 1));
  recordFrontendError("render_error");
  vi.setSystemTime(Date.UTC(2026, 0, 2));
  for (let i = 0; i < 80; i++) recordFrontendError("unhandled_rejection");
  const entry = {
    timestamp: "2026-01-03T00:00:00Z",
    severity: "warning" as const,
    code: "origin_mismatch",
    message: privateText,
    request_id: privateText,
  };
  const report = buildSupportReport({
    desktop: false,
    counts: { tasks: 83, plugins: 2 },
    entries: [
      { ...entry, code: "server_starting" },
      ...Array.from({ length: 80 }, () => entry),
      { ...entry, code: "private_token", timestamp: privateText },
    ],
  });
  expect(report).toContain("Tasks: 83");
  expect(report).toContain("Installed plugins: 2");
  expect(report).toContain("unhandled_rejection");
  expect(report).toContain("warning origin_mismatch");
  expect(report).not.toMatch(/private|Lost task|render_error|server_starting/);
  expect(report.length).toBeLessThan(7000);
  clearFrontendErrors();
  expect(getFrontendErrors()).toEqual([]);
  const offline = buildSupportReport({ desktop: true, entries: null, counts: null });
  expect(offline).toContain("Tasks: Unavailable");
  expect(offline).toContain("Server events\nUnavailable");
  expect(offline).not.toContain("unhandled_rejection");
});
