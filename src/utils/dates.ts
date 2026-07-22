import { calendarDayKey, currentCalendarDayKey } from "./calendar-day.js";

/** Check if a date string represents today. */
export function isToday(dateStr: string): boolean {
  return calendarDayKey(dateStr) === currentCalendarDayKey();
}

/** Check if a date string is on a calendar day before today. */
export function isOverdue(dateStr: string): boolean {
  const day = calendarDayKey(dateStr);
  return day !== null && day < currentCalendarDayKey();
}

/** Format a date for display. */
export function formatDate(dateStr: string, includeTime: boolean = false): string {
  const day = calendarDayKey(dateStr);
  if (day === null) return dateStr;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? `${day}T00:00:00` : dateStr);
  if (includeTime) {
    return date.toLocaleString();
  }
  return date.toLocaleDateString();
}

/** Get the start of today as an ISO string. */
export function todayStart(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

/** Get the end of today as an ISO string. */
export function todayEnd(): string {
  const d = new Date();
  d.setHours(23, 59, 59, 999);
  return d.toISOString();
}
