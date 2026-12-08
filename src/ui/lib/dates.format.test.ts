import { afterEach, expect, it } from "vitest";
import { formatDate, formatRelativeDate } from "./dates";

// Golden comparison with the previous per-call formatting. The zones run in one
// process, so formatters cached under the first zone are reused in the others.
const ZONES = [
  "UTC",
  "America/Los_Angeles",
  "Asia/Kolkata",
  "Pacific/Kiritimati",
  "America/St_Johns",
  "Australia/Lord_Howe",
  "Pacific/Pago_Pago",
];
const DAYS = ["2026-01-01", "2026-03-08", "2026-03-29", "2026-11-01", "2024-02-29", "1999-12-31"];
const INSTANTS = ["2026-07-23T23:30:00Z", "2026-03-08T10:00:00Z", "2026-12-31T12:00:00-11:00"];
const originalZone = process.env.TZ;

afterEach(() => {
  if (originalZone === undefined) delete process.env.TZ;
  else process.env.TZ = originalZone;
});

function previousCalendarDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return value.length === 10 ? new Date(year, month - 1, day) : new Date(value);
}

it("switches the process time zone, so the comparison below is meaningful", () => {
  const noon = Date.UTC(2026, 0, 1, 12);
  process.env.TZ = "UTC";
  const utcHour = new Date(noon).getHours();
  process.env.TZ = "Asia/Kolkata";
  expect([utcHour, new Date(noon).getHours()]).toEqual([12, 17]);
});

it("formats short and long dates exactly as before in every time zone", () => {
  for (const zone of ZONES) {
    process.env.TZ = zone;
    for (const value of [...DAYS, ...INSTANTS]) {
      const date = previousCalendarDate(value);
      expect([zone, value, formatDate(value, date, "short")]).toEqual([
        zone,
        value,
        date.toLocaleDateString(undefined, { year: "numeric", month: "numeric", day: "numeric" }),
      ]);
      expect([zone, value, formatDate(value, date, "long")]).toEqual([
        zone,
        value,
        date.toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }),
      ]);
    }
  }
});

it("keeps the relative labels in every time zone", () => {
  for (const zone of ZONES) {
    process.env.TZ = zone;
    const now = new Date(2026, 6, 23, 9);
    expect(
      ["2026-07-23", "2026-07-24", "2026-07-22", "2026-07-25", "2026-07-29", "2026-07-20"].map(
        (day) => formatRelativeDate(day, now),
      ),
    ).toEqual(["Today", "Tomorrow", "Yesterday", "Saturday", "Wednesday", "Jul 20"]);
    expect(formatRelativeDate("2026-07-30", now)).toBe("Jul 30");
    expect(formatRelativeDate("2027-01-05", now)).toBe("Jan 5, 2027");
    expect(formatRelativeDate("2025-12-31", now)).toBe("Dec 31, 2025");
  }
});
