/**
 * Recurrence rule handling for recurring tasks.
 *
 * Recurrence strings follow a simplified RRULE-like format:
 * - "daily" — every day
 * - "weekly" — every week (same day)
 * - "monthly" — every month (same date)
 * - "yearly" — every year (same month/day)
 * - "weekdays" — every Mon-Fri
 * - "every N days" — every N days
 * - "every N weeks" — every N weeks
 */

export type RecurrenceCalendarBasis = "local" | "utc";

export function getNextOccurrence(
  recurrence: string,
  fromDate: Date,
  monthlyAnchorDay?: number,
  calendarBasis: RecurrenceCalendarBasis = "local",
): Date | null {
  const next = new Date(fromDate);
  const getDayOfMonth = (): number =>
    calendarBasis === "utc" ? next.getUTCDate() : next.getDate();
  const setDayOfMonth = (day: number): void => {
    if (calendarBasis === "utc") next.setUTCDate(day);
    else next.setDate(day);
  };
  const addDays = (days: number): void => setDayOfMonth(getDayOfMonth() + days);

  switch (recurrence) {
    case "daily":
      addDays(1);
      return next;
    case "weekly":
      addDays(7);
      return next;
    case "monthly": {
      const anchorDay =
        monthlyAnchorDay !== undefined &&
        Number.isInteger(monthlyAnchorDay) &&
        monthlyAnchorDay >= 1 &&
        monthlyAnchorDay <= 31
          ? monthlyAnchorDay
          : getDayOfMonth();
      // Supplying date 0 selects the target month's final day without allowing
      // the source day to overflow through a shorter month.
      if (calendarBasis === "utc") next.setUTCMonth(next.getUTCMonth() + 2, 0);
      else next.setMonth(next.getMonth() + 2, 0);
      setDayOfMonth(Math.min(anchorDay, getDayOfMonth()));
      return next;
    }
    case "yearly":
      if (calendarBasis === "utc") next.setUTCFullYear(next.getUTCFullYear() + 1);
      else next.setFullYear(next.getFullYear() + 1);
      return next;
    case "weekdays": {
      do {
        addDays(1);
      } while (
        (calendarBasis === "utc" ? next.getUTCDay() : next.getDay()) === 0 ||
        (calendarBasis === "utc" ? next.getUTCDay() : next.getDay()) === 6
      );
      return next;
    }
    default: {
      // "every N days" or "every N weeks"
      const match = recurrence.match(/^every\s+(\d+)\s+(day|week)s?$/);
      if (match) {
        const n = parseInt(match[1], 10);
        const unit = match[2];
        if (unit === "day") addDays(n);
        if (unit === "week") addDays(n * 7);
        return next;
      }
      return null;
    }
  }
}
