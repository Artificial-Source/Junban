export type CalendarDayBasis = "local" | "utc";

const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function validDateOnly(value: string): boolean {
  if (!DATE_ONLY_PATTERN.test(value)) return false;

  const [year, month, day] = value.split("-").map(Number);
  const candidate = new Date(0);
  candidate.setUTCHours(0, 0, 0, 0);
  candidate.setUTCFullYear(year, month - 1, day);
  return (
    candidate.getUTCFullYear() === year &&
    candidate.getUTCMonth() === month - 1 &&
    candidate.getUTCDate() === day
  );
}

function dateKey(date: Date, basis: CalendarDayBasis): string {
  const year = basis === "utc" ? date.getUTCFullYear() : date.getFullYear();
  const month = (basis === "utc" ? date.getUTCMonth() : date.getMonth()) + 1;
  const day = basis === "utc" ? date.getUTCDate() : date.getDate();

  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Return the calendar day represented by a task date value.
 *
 * A strict YYYY-MM-DD value is a floating calendar date and is never shifted by
 * a timezone. Every other accepted value is an instant classified in either the
 * consuming runtime's local calendar (the default) or an explicitly UTC calendar.
 */
export function calendarDayKey(
  value: string | Date,
  basis: CalendarDayBasis = "local",
): string | null {
  if (typeof value === "string" && DATE_ONLY_PATTERN.test(value)) {
    return validDateOnly(value) ? value : null;
  }

  if (typeof value === "string") {
    if (!ISO_INSTANT_PATTERN.test(value) || !validDateOnly(value.slice(0, 10))) return null;
    const [hour, minute, second = 0] = value.slice(11).split(/[Z+-]/, 1)[0].split(":").map(Number);
    if (hour > 23 || minute > 59 || second >= 60) return null;
  }

  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : dateKey(date, basis);
}

/** Return a guaranteed key for the current (or supplied) runtime calendar day. */
export function currentCalendarDayKey(
  now: Date = new Date(),
  basis: CalendarDayBasis = "local",
): string {
  const key = calendarDayKey(now, basis);
  if (key === null) throw new RangeError("Cannot classify an invalid Date");
  return key;
}

/** Shift a validated calendar-day key without involving a runtime timezone. */
export function shiftCalendarDayKey(dayKey: string, days: number): string {
  if (!validDateOnly(dayKey)) throw new RangeError(`Invalid calendar day: ${dayKey}`);
  const date = new Date(`${dayKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return dateKey(date, "utc");
}

/** Return the signed whole-day distance from one validated calendar key to another. */
export function calendarDayDifference(left: string, right: string): number {
  if (!validDateOnly(left) || !validDateOnly(right)) {
    throw new RangeError("Cannot compare invalid calendar days");
  }
  return (
    (new Date(`${left}T00:00:00.000Z`).getTime() - new Date(`${right}T00:00:00.000Z`).getTime()) /
    86_400_000
  );
}
