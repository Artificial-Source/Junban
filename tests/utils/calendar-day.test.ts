import { afterEach, describe, expect, it } from "vitest";
import {
  calendarDayDifference,
  calendarDayKey,
  currentCalendarDayKey,
  shiftCalendarDayKey,
} from "../../src/utils/calendar-day.js";

const originalTimeZone = process.env.TZ;

afterEach(() => {
  if (originalTimeZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimeZone;
});

describe("calendarDayKey", () => {
  it("classifies timestamps in the process-local calendar at the retained Los Angeles boundary", () => {
    process.env.TZ = "America/Los_Angeles";

    expect(calendarDayKey("2025-06-19T00:00:00Z")).toBe("2025-06-18");
    expect(currentCalendarDayKey(new Date("2025-06-19T00:00:00Z"))).toBe("2025-06-18");
  });

  it("keeps strict date-only literals floating west of UTC", () => {
    process.env.TZ = "America/Los_Angeles";

    expect(calendarDayKey("2025-06-19")).toBe("2025-06-19");
  });

  it("keeps strict date-only literals floating east of UTC", () => {
    process.env.TZ = "Asia/Tokyo";

    expect(calendarDayKey("2025-06-19")).toBe("2025-06-19");
    expect(calendarDayKey("2025-06-18T16:00:00Z")).toBe("2025-06-19");
  });

  it("supports an explicit UTC calendar for timezone-neutral consumers", () => {
    process.env.TZ = "America/Los_Angeles";

    expect(calendarDayKey("2025-06-19T00:00:00Z", "utc")).toBe("2025-06-19");
    expect(calendarDayKey("2025-06-19", "utc")).toBe("2025-06-19");
  });

  it.each([
    "",
    "2025-6-19",
    "2025-06-19T",
    "2025-02-29",
    "2025-13-01",
    "2025-02-29T00:00:00Z",
    "2025-06-19T24:00:00Z",
    "not-a-date",
  ])("rejects invalid calendar input %j", (value) => {
    expect(calendarDayKey(value)).toBeNull();
  });
});

describe("calendar-day arithmetic", () => {
  it("shifts strict day keys across month boundaries", () => {
    expect(shiftCalendarDayKey("2024-02-28", 1)).toBe("2024-02-29");
    expect(shiftCalendarDayKey("2025-03-01", -1)).toBe("2025-02-28");
  });

  it("compares day keys without daylight-saving elapsed-time drift", () => {
    expect(calendarDayDifference("2025-11-03", "2025-11-01")).toBe(2);
  });
});
