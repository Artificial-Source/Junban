export interface LocalWallTime {
  year: number;
  /** One-based calendar month. */
  month: number;
  day: number;
  hour: number;
  minute: number;
}

/** Matches Date#getTimezoneOffset: minutes added to local time to obtain UTC. */
export type TimezoneOffsetResolver = (instantMs: number) => number;

export interface LocalInstantCandidate {
  instantMs: number;
  iso: string;
  offsetMinutes: number;
}

export interface LocalWallTimeResolution {
  kind: "valid" | "nonexistent" | "ambiguous";
  candidates: LocalInstantCandidate[];
}

export const REMINDER_OFFSET_VALUES = ["0", "5", "15", "30", "60"] as const;
export type ReminderOffsetSetting = (typeof REMINDER_OFFSET_VALUES)[number];

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

export const systemTimezoneOffset: TimezoneOffsetResolver = (instantMs) =>
  new Date(instantMs).getTimezoneOffset();

function asInstantMs(instant: string | number | Date): number {
  const instantMs =
    typeof instant === "number"
      ? instant
      : instant instanceof Date
        ? instant.getTime()
        : Date.parse(instant);
  if (!Number.isFinite(instantMs)) throw new RangeError("Invalid instant");
  return instantMs;
}

function wallTimeAsUtcMs(wallTime: LocalWallTime): number {
  return Date.UTC(
    wallTime.year,
    wallTime.month - 1,
    wallTime.day,
    wallTime.hour,
    wallTime.minute,
    0,
    0,
  );
}

function isSameWallTime(left: LocalWallTime, right: LocalWallTime): boolean {
  return (
    left.year === right.year &&
    left.month === right.month &&
    left.day === right.day &&
    left.hour === right.hour &&
    left.minute === right.minute
  );
}

export function isValidLocalWallTime(wallTime: LocalWallTime): boolean {
  if (!Number.isInteger(wallTime.year) || wallTime.year < 1 || wallTime.year > 9999) return false;
  if (!Number.isInteger(wallTime.month) || wallTime.month < 1 || wallTime.month > 12) return false;
  if (!Number.isInteger(wallTime.day) || wallTime.day < 1 || wallTime.day > 31) return false;
  if (!Number.isInteger(wallTime.hour) || wallTime.hour < 0 || wallTime.hour > 23) return false;
  if (!Number.isInteger(wallTime.minute) || wallTime.minute < 0 || wallTime.minute > 59)
    return false;

  const normalized = new Date(wallTimeAsUtcMs(wallTime));
  return (
    normalized.getUTCFullYear() === wallTime.year &&
    normalized.getUTCMonth() + 1 === wallTime.month &&
    normalized.getUTCDate() === wallTime.day &&
    normalized.getUTCHours() === wallTime.hour &&
    normalized.getUTCMinutes() === wallTime.minute
  );
}

/** Convert an absolute instant to the wall time shown by the supplied/current timezone. */
export function instantToLocalWallTime(
  instant: string | number | Date,
  offsetResolver: TimezoneOffsetResolver = systemTimezoneOffset,
): LocalWallTime {
  const instantMs = asInstantMs(instant);
  const offsetMinutes = offsetResolver(instantMs);
  if (!Number.isFinite(offsetMinutes)) throw new RangeError("Invalid timezone offset");
  const localAsUtc = new Date(instantMs - offsetMinutes * MINUTE_MS);
  return {
    year: localAsUtc.getUTCFullYear(),
    month: localAsUtc.getUTCMonth() + 1,
    day: localAsUtc.getUTCDate(),
    hour: localAsUtc.getUTCHours(),
    minute: localAsUtc.getUTCMinutes(),
  };
}

/**
 * Resolve a local wall time to all matching absolute instants.
 *
 * Zero matches is a daylight-saving gap. Two matches is the repeated fall-back hour.
 * The resolver is injected so this boundary remains deterministic in tests and reusable
 * if the host timezone changes.
 */
export function resolveLocalWallTime(
  wallTime: LocalWallTime,
  offsetResolver: TimezoneOffsetResolver = systemTimezoneOffset,
): LocalWallTimeResolution {
  if (!isValidLocalWallTime(wallTime)) return { kind: "nonexistent", candidates: [] };

  const localAsUtcMs = wallTimeAsUtcMs(wallTime);
  // Offsets immediately around the requested date contain both sides of normal timezone
  // transitions. Candidate validation below rejects offsets that do not apply at the instant.
  const probeHours = [-48, -24, -6, 0, 6, 24, 48];
  const offsets = new Set<number>();
  for (const hours of probeHours) {
    const offset = offsetResolver(localAsUtcMs + hours * HOUR_MS);
    if (Number.isFinite(offset)) offsets.add(offset);
  }

  const byInstant = new Map<number, LocalInstantCandidate>();
  for (const offsetMinutes of offsets) {
    const instantMs = localAsUtcMs + offsetMinutes * MINUTE_MS;
    if (!isSameWallTime(instantToLocalWallTime(instantMs, offsetResolver), wallTime)) continue;
    byInstant.set(instantMs, {
      instantMs,
      iso: new Date(instantMs).toISOString(),
      offsetMinutes,
    });
  }

  const candidates = [...byInstant.values()].sort(
    (left, right) => left.instantMs - right.instantMs,
  );
  if (candidates.length === 0) return { kind: "nonexistent", candidates };
  if (candidates.length > 1) return { kind: "ambiguous", candidates };
  return { kind: "valid", candidates };
}

export function parseLocalDateAndTime(dateValue: string, timeValue: string): LocalWallTime | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(timeValue);
  if (!dateMatch || !timeMatch) return null;
  const wallTime: LocalWallTime = {
    year: Number(dateMatch[1]),
    month: Number(dateMatch[2]),
    day: Number(dateMatch[3]),
    hour: Number(timeMatch[1]),
    minute: Number(timeMatch[2]),
  };
  return isValidLocalWallTime(wallTime) ? wallTime : null;
}

export function localDateValue(wallTime: LocalWallTime): string {
  return `${String(wallTime.year).padStart(4, "0")}-${String(wallTime.month).padStart(2, "0")}-${String(wallTime.day).padStart(2, "0")}`;
}

export function localTimeValue(wallTime: LocalWallTime): string {
  return `${String(wallTime.hour).padStart(2, "0")}:${String(wallTime.minute).padStart(2, "0")}`;
}

/** Format a Date#getTimezoneOffset value as the corresponding deterministic UTC offset. */
export function formatUtcOffset(offsetMinutes: number): string {
  const utcOffsetMinutes = -offsetMinutes;
  const sign = utcOffsetMinutes >= 0 ? "+" : "−";
  const absoluteMinutes = Math.abs(utcOffsetMinutes);
  const hours = Math.floor(absoluteMinutes / 60);
  const minutes = absoluteMinutes % 60;
  return `UTC${sign}${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function normalizeReminderOffset(value: unknown): ReminderOffsetSetting {
  return REMINDER_OFFSET_VALUES.includes(value as ReminderOffsetSetting)
    ? (value as ReminderOffsetSetting)
    : "0";
}

export function reminderOffsetMinutes(value: unknown): number {
  return Number(normalizeReminderOffset(value));
}

interface DefaultReminderOptions {
  dueDate: string | null | undefined;
  dueTime: boolean | null | undefined;
  offsetSetting: unknown;
  nowMs?: number;
}

/**
 * Build the initial absolute instant for a new reminder. Timed due dates retain their
 * absolute meaning; otherwise the draft starts one hour in the future, rounded up to a
 * quarter hour so it can never silently default to an already-passed local midnight.
 */
export function defaultReminderIso({
  dueDate,
  dueTime,
  offsetSetting,
  nowMs = Date.now(),
}: DefaultReminderOptions): string {
  if (dueTime && dueDate) {
    const dueMs = Date.parse(dueDate);
    if (Number.isFinite(dueMs)) {
      return new Date(dueMs - reminderOffsetMinutes(offsetSetting) * MINUTE_MS).toISOString();
    }
  }

  const oneHourFromNow = nowMs + HOUR_MS;
  const roundedFutureMs = Math.ceil(oneHourFromNow / (15 * MINUTE_MS)) * 15 * MINUTE_MS;
  return new Date(roundedFutureMs).toISOString();
}
