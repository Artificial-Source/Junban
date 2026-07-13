import { describe, expect, it } from "vitest";
import {
  defaultReminderIso,
  formatUtcOffset,
  instantToLocalWallTime,
  normalizeReminderOffset,
  reminderOffsetMinutes,
  resolveLocalWallTime,
  type TimezoneOffsetResolver,
} from "../../../src/ui/utils/local-wall-time.js";

const fixedOffset =
  (minutes: number): TimezoneOffsetResolver =>
  () =>
    minutes;

// America/New_York transition instants in 2024, expressed with Date#getTimezoneOffset signs.
const newYork2024: TimezoneOffsetResolver = (instantMs) => {
  const springForward = Date.parse("2024-03-10T07:00:00.000Z");
  const fallBack = Date.parse("2024-11-03T06:00:00.000Z");
  if (instantMs < springForward) return 300;
  if (instantMs < fallBack) return 240;
  return 300;
};

describe("local wall time helpers", () => {
  it("converts a UTC instant to the current local wall date and time without ISO slicing", () => {
    expect(instantToLocalWallTime("2026-01-15T02:30:00.000Z", fixedOffset(480))).toEqual({
      year: 2026,
      month: 1,
      day: 14,
      hour: 18,
      minute: 30,
    });
  });

  it("resolves an ordinary local wall time to one canonical UTC instant", () => {
    const result = resolveLocalWallTime(
      { year: 2026, month: 1, day: 14, hour: 18, minute: 30 },
      fixedOffset(480),
    );

    expect(result.kind).toBe("valid");
    expect(result.candidates.map((candidate) => candidate.iso)).toEqual([
      "2026-01-15T02:30:00.000Z",
    ]);
  });

  it("detects a nonexistent spring-forward wall time", () => {
    const result = resolveLocalWallTime(
      { year: 2024, month: 3, day: 10, hour: 2, minute: 30 },
      newYork2024,
    );

    expect(result).toEqual({ kind: "nonexistent", candidates: [] });
  });

  it("returns deterministic earlier and later instants for a fall-back overlap", () => {
    const result = resolveLocalWallTime(
      { year: 2024, month: 11, day: 3, hour: 1, minute: 30 },
      newYork2024,
    );

    expect(result.kind).toBe("ambiguous");
    expect(result.candidates).toMatchObject([
      { iso: "2024-11-03T05:30:00.000Z", offsetMinutes: 240 },
      { iso: "2024-11-03T06:30:00.000Z", offsetMinutes: 300 },
    ]);
    expect(formatUtcOffset(result.candidates[0].offsetMinutes)).toBe("UTC−04:00");
    expect(formatUtcOffset(result.candidates[1].offsetMinutes)).toBe("UTC−05:00");
  });

  it("displays the same stored instant in the newly supplied timezone", () => {
    const instant = "2026-07-01T12:00:00.000Z";

    expect(instantToLocalWallTime(instant, fixedOffset(240))).toMatchObject({ hour: 8, day: 1 });
    expect(instantToLocalWallTime(instant, fixedOffset(420))).toMatchObject({ hour: 5, day: 1 });
  });
});

describe("new reminder defaults", () => {
  it("subtracts only an allowed configured offset from a timed due instant", () => {
    expect(
      defaultReminderIso({
        dueDate: "2026-08-12T15:00:00.000Z",
        dueTime: true,
        offsetSetting: "30",
        nowMs: Date.parse("2026-08-01T00:00:00.000Z"),
      }),
    ).toBe("2026-08-12T14:30:00.000Z");
  });

  it("normalizes unsupported offset values instead of applying arbitrary settings", () => {
    expect(normalizeReminderOffset("45")).toBe("0");
    expect(reminderOffsetMinutes("-60")).toBe(0);
    expect(
      defaultReminderIso({
        dueDate: "2026-08-12T15:00:00.000Z",
        dueTime: true,
        offsetSetting: "45",
      }),
    ).toBe("2026-08-12T15:00:00.000Z");
  });

  it("uses a rounded future instant for untimed or missing due dates", () => {
    const nowMs = Date.parse("2026-08-12T23:37:30.000Z");
    const result = defaultReminderIso({
      dueDate: "2026-08-12T00:00:00.000Z",
      dueTime: false,
      offsetSetting: "15",
      nowMs,
    });

    expect(result).toBe("2026-08-13T00:45:00.000Z");
    expect(Date.parse(result)).toBeGreaterThan(nowMs);
  });
});
