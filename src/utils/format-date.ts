import { calendarDayKey, currentCalendarDayKey } from "./calendar-day.js";

/** Format a date string according to user preferences. */
export function formatTaskDate(
  isoDate: string,
  format: "relative" | "short" | "long" | "iso",
): string {
  const dayKey = calendarDayKey(isoDate);
  if (dayKey === null) return isoDate;
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(isoDate) ? `${isoDate}T00:00:00` : isoDate);

  switch (format) {
    case "relative":
      return formatRelative(date);
    case "short":
      return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    case "long":
      return date.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
    case "iso":
      return dayKey;
    default:
      return isoDate;
  }
}

/** Format a time string according to user preferences. */
export function formatTaskTime(isoDate: string, timeFormat: "12h" | "24h"): string {
  const date = new Date(isoDate);
  if (isNaN(date.getTime())) return "";

  if (timeFormat === "24h") {
    return date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true });
}

function formatRelative(date: Date): string {
  const now = new Date();
  const todayStr = toDateKey(now);
  const dateStr = toDateKey(date);

  if (dateStr === todayStr) return "Today";

  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (dateStr === toDateKey(yesterday)) return "Yesterday";

  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (dateStr === toDateKey(tomorrow)) return "Tomorrow";

  // Within the next 6 days — show weekday name
  const diffMs = date.getTime() - now.getTime();
  const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays > 1 && diffDays <= 6) {
    return date.toLocaleDateString("en-US", { weekday: "long" });
  }

  // Fallback: short date without year if same year
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function toDateKey(d: Date): string {
  return currentCalendarDayKey(d);
}
