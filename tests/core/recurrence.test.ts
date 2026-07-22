import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getNextOccurrence } from "../../src/core/recurrence.js";

const originalTimeZone = process.env.TZ;
const BASE = new Date("2025-01-15T10:00:00Z"); // Wednesday in UTC

beforeEach(() => {
  process.env.TZ = "UTC";
});

afterEach(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

describe("getNextOccurrence", () => {
  it("daily: returns next day", () => {
    const next = getNextOccurrence("daily", BASE);
    expect(next).not.toBeNull();
    expect(next!.getDate()).toBe(16);
  });

  it("weekly: returns 7 days later", () => {
    const next = getNextOccurrence("weekly", BASE);
    expect(next).not.toBeNull();
    expect(next!.getDate()).toBe(22);
  });

  it("monthly: returns next month same date", () => {
    const next = getNextOccurrence("monthly", BASE);
    expect(next).not.toBeNull();
    expect(next!.getMonth()).toBe(1); // February
    expect(next!.getDate()).toBe(15);
  });

  it.each([
    ["2025-01-30T10:00:00Z", "2025-02-28T10:00:00.000Z"],
    ["2025-01-31T10:00:00Z", "2025-02-28T10:00:00.000Z"],
    ["2024-01-31T10:00:00Z", "2024-02-29T10:00:00.000Z"],
  ])("monthly: clamps %s to the target month end", (from, expected) => {
    expect(getNextOccurrence("monthly", new Date(from))?.toISOString()).toBe(expected);
  });

  it("monthly: restores a supplied lineage anchor after a clamped month", () => {
    const february = new Date("2025-02-28T10:00:00Z");

    expect(getNextOccurrence("monthly", february, 31)?.toISOString()).toBe(
      "2025-03-31T10:00:00.000Z",
    );
  });

  it("monthly: preserves process-local wall time across DST", () => {
    const originalTimeZone = process.env.TZ;
    process.env.TZ = "America/New_York";
    try {
      const february = new Date("2024-02-10T14:00:00.000Z"); // 09:00 EST

      expect(getNextOccurrence("monthly", february)?.toISOString()).toBe(
        "2024-03-10T13:00:00.000Z", // 09:00 EDT
      );
    } finally {
      if (originalTimeZone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimeZone;
    }
  });

  it.each([
    ["America/Los_Angeles", 2025, "2025-02-28T00:00:00.000Z"],
    ["America/Los_Angeles", 2024, "2024-02-29T00:00:00.000Z"],
    ["Pacific/Kiritimati", 2025, "2025-02-28T00:00:00.000Z"],
    ["Pacific/Kiritimati", 2024, "2024-02-29T00:00:00.000Z"],
  ])(
    "monthly: uses UTC calendar fields for floating dates in %s (%i)",
    (timeZone, year, february) => {
      const originalTimeZone = process.env.TZ;
      process.env.TZ = timeZone;
      try {
        const next = getNextOccurrence(
          "monthly",
          new Date(`${year}-01-31T00:00:00.000Z`),
          31,
          "utc",
        );
        expect(next?.toISOString()).toBe(february);
        expect(getNextOccurrence("monthly", next!, 31, "utc")?.toISOString()).toBe(
          `${year}-03-31T00:00:00.000Z`,
        );
      } finally {
        if (originalTimeZone === undefined) delete process.env.TZ;
        else process.env.TZ = originalTimeZone;
      }
    },
  );

  it("yearly: returns same date next year", () => {
    const next = getNextOccurrence("yearly", BASE);
    expect(next).not.toBeNull();
    expect(next!.getFullYear()).toBe(2026);
    expect(next!.getMonth()).toBe(0); // January
    expect(next!.getDate()).toBe(15);
  });

  it("yearly: handles leap year (Feb 29 → Mar 1)", () => {
    // 2024 is a leap year, Feb 29 exists
    const leapDay = new Date("2024-02-29T10:00:00Z");
    const next = getNextOccurrence("yearly", leapDay);
    expect(next).not.toBeNull();
    // 2025 is not a leap year — JS Date rolls Feb 29 → Mar 1
    expect(next!.getFullYear()).toBe(2025);
    expect(next!.getMonth()).toBe(2); // March
    expect(next!.getDate()).toBe(1);
  });

  it("weekdays: skips Saturday and Sunday", () => {
    // Friday Jan 17
    const friday = new Date("2025-01-17T10:00:00Z");
    const next = getNextOccurrence("weekdays", friday);
    expect(next).not.toBeNull();
    // Should be Monday Jan 20, not Saturday Jan 18
    expect(next!.getDay()).toBe(1); // Monday
    expect(next!.getDate()).toBe(20);
  });

  it("weekdays: Wednesday → Thursday", () => {
    const next = getNextOccurrence("weekdays", BASE);
    expect(next).not.toBeNull();
    expect(next!.getDay()).toBe(4); // Thursday
    expect(next!.getDate()).toBe(16);
  });

  it("weekdays: Saturday → Monday", () => {
    const saturday = new Date("2025-01-18T10:00:00Z");
    const next = getNextOccurrence("weekdays", saturday);
    expect(next).not.toBeNull();
    expect(next!.getDay()).toBe(1); // Monday
    expect(next!.getDate()).toBe(20);
  });

  it("every N days", () => {
    const next = getNextOccurrence("every 3 days", BASE);
    expect(next).not.toBeNull();
    expect(next!.getDate()).toBe(18);
  });

  it("every 1 day", () => {
    const next = getNextOccurrence("every 1 day", BASE);
    expect(next).not.toBeNull();
    expect(next!.getDate()).toBe(16);
  });

  it("every N weeks", () => {
    const next = getNextOccurrence("every 2 weeks", BASE);
    expect(next).not.toBeNull();
    expect(next!.getDate()).toBe(29);
  });

  it("every 1 week", () => {
    const next = getNextOccurrence("every 1 week", BASE);
    expect(next).not.toBeNull();
    expect(next!.getDate()).toBe(22);
  });

  it("returns null for unrecognized recurrence", () => {
    expect(getNextOccurrence("biweekly", BASE)).toBeNull();
    expect(getNextOccurrence("", BASE)).toBeNull();
    expect(getNextOccurrence("every", BASE)).toBeNull();
    expect(getNextOccurrence("every 3 months", BASE)).toBeNull();
  });

  it("does not mutate the input date", () => {
    const original = new Date(BASE);
    getNextOccurrence("daily", BASE);
    expect(BASE.getTime()).toBe(original.getTime());
  });
});
