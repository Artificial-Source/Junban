import { useState, useRef, useEffect, useCallback, useId, useMemo } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useClickOutside } from "../hooks/useClickOutside.js";
import { useFocusTrap } from "../hooks/useFocusTrap.js";
import {
  isTaskMutationApplied,
  isTaskMutationOutcome,
  type TaskMutationOutcome,
} from "../task-mutations.js";
import { TaskMutationFeedback, taskMutationThrownMessage } from "./TaskMutationFeedback.js";
import { calendarDayKey } from "../../utils/calendar-day.js";
import {
  defaultReminderIso,
  formatUtcOffset,
  instantToLocalWallTime,
  localDateValue,
  localTimeValue,
  parseLocalDateAndTime,
  resolveLocalWallTime,
  systemTimezoneOffset,
  type LocalWallTime,
  type TimezoneOffsetResolver,
} from "../utils/local-wall-time.js";

export interface DatePickerChangeMetadata {
  /** The exact local calendar fields selected by the user, before UTC serialization. */
  localWallTime: LocalWallTime | null;
  /** Whether the selected local wall time is meaningfully later than local midnight. */
  hasTime: boolean;
}

interface DatePickerProps {
  value: string | null;
  onChange: (
    date: string | null,
    metadata: DatePickerChangeMetadata,
  ) => void | TaskMutationOutcome<unknown> | Promise<void | TaskMutationOutcome<unknown>>;
  showTime?: boolean;
  onClose: () => void;
  /** Initial absolute instant used only for a new date/time draft (`value` remains authoritative). */
  defaultValue?: string;
  /** Ref to the trigger element for positioning the portal and restoring focus. */
  triggerRef?: React.RefObject<HTMLElement | null>;
  /** Fixed position for portal rendering without a trigger element (e.g. from context menu). */
  fixedPosition?: { x: number; y: number };
  /** Explicit focus target for launchers, such as a task row, that disappear before mount. */
  returnFocusTarget?: HTMLElement | null;
  /** Existing modal subtree that should own this portal instead of document.body. */
  portalTarget?: HTMLElement | null;
  /** Injectable host-timezone boundary for deterministic tests. */
  offsetResolver?: TimezoneOffsetResolver;
  /** Injectable accessible timezone name for deterministic tests. */
  timezoneLabel?: string;
}

const DAYS = [
  { short: "Su", long: "Sunday" },
  { short: "Mo", long: "Monday" },
  { short: "Tu", long: "Tuesday" },
  { short: "We", long: "Wednesday" },
  { short: "Th", long: "Thursday" },
  { short: "Fr", long: "Friday" },
  { short: "Sa", long: "Saturday" },
];

function getMonthDays(year: number, month: number) {
  const first = new Date(year, month, 1);
  const last = new Date(year, month + 1, 0);
  const startDay = first.getDay();
  const totalDays = last.getDate();

  const cells: (number | null)[] = [];
  for (let i = 0; i < startDay; i++) cells.push(null);
  for (let day = 1; day <= totalDays; day++) cells.push(day);
  return cells;
}

function toDateStr(year: number, month: number, day: number): string {
  const paddedMonth = String(month + 1).padStart(2, "0");
  const paddedDay = String(day).padStart(2, "0");
  return `${year}-${paddedMonth}-${paddedDay}`;
}

function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

function addDaysToDateValue(dateValue: string, days: number): string {
  const [year, month, day] = dateValue.split("-").map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + days));
  return toDateStr(result.getUTCFullYear(), result.getUTCMonth(), result.getUTCDate());
}

function weekdayForDateValue(dateValue: string): number {
  const [year, month, day] = dateValue.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function accessibleDayLabel(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month, day, 12)).toLocaleDateString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

function datePickerDayKey(value: string): string | null {
  const classified = calendarDayKey(value);
  if (classified !== null) return classified;

  // DatePicker change values are local wall times until their caller resolves
  // them to an instant; they are not task due-date timestamps yet.
  const localWall = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.exec(value);
  return localWall ? calendarDayKey(localWall[1]) : null;
}

function hostTimezoneLabel(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Local time";
  } catch {
    return "Local time";
  }
}

function initialDateTimeDraft(
  value: string | null,
  defaultValue: string | undefined,
  offsetResolver: TimezoneOffsetResolver,
) {
  const source =
    value ??
    defaultValue ??
    defaultReminderIso({
      dueDate: null,
      dueTime: false,
      offsetSetting: "0",
    });
  let wallTime;
  try {
    wallTime = instantToLocalWallTime(source, offsetResolver);
  } catch {
    wallTime = instantToLocalWallTime(
      defaultReminderIso({ dueDate: null, dueTime: false, offsetSetting: "0" }),
      offsetResolver,
    );
  }
  const resolution = resolveLocalWallTime(wallTime, offsetResolver);
  const sourceMs = Date.parse(source);
  const laterCandidate = resolution.candidates.at(-1);
  return {
    dateValue: localDateValue(wallTime),
    timeValue: localTimeValue(wallTime),
    disambiguation:
      resolution.kind === "ambiguous" && laterCandidate?.instantMs === sourceMs
        ? ("later" as const)
        : ("earlier" as const),
    wallTime,
  };
}

export function DatePicker({
  value,
  onChange,
  showTime = false,
  onClose,
  defaultValue,
  triggerRef,
  fixedPosition,
  returnFocusTarget,
  portalTarget,
  offsetResolver = systemTimezoneOffset,
  timezoneLabel,
}: DatePickerProps) {
  const [initialState] = useState(() => {
    const now = new Date();
    const dateTime = showTime ? initialDateTimeDraft(value, defaultValue, offsetResolver) : null;
    return {
      now,
      dateTime,
      legacyDate: value ? new Date(value) : now,
    };
  });
  const initialWallTime = initialState.dateTime?.wallTime;
  const [viewYear, setViewYear] = useState(
    initialWallTime?.year ?? initialState.legacyDate.getFullYear(),
  );
  const [viewMonth, setViewMonth] = useState(
    initialWallTime ? initialWallTime.month - 1 : initialState.legacyDate.getMonth(),
  );
  const [draftDate, setDraftDate] = useState<string | null>(
    initialState.dateTime?.dateValue ?? null,
  );
  const [timeValue, setTimeValue] = useState(initialState.dateTime?.timeValue ?? "");
  const [disambiguation, setDisambiguation] = useState<"earlier" | "later">(
    initialState.dateTime?.disambiguation ?? "earlier",
  );
  const [mutationPending, setMutationPending] = useState(false);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [dismissFeedback, setDismissFeedback] = useState<string | null>(null);
  const mutationPendingRef = useRef(false);
  const ref = useRef<HTMLDivElement>(null);
  const usePortal = fixedPosition != null || triggerRef != null;
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const titleId = useId();
  const dateLabelId = useId();
  const monthLabelId = useId();
  const timeInputId = useId();
  const timezoneId = useId();
  const errorId = useId();
  const mutationErrorId = useId();
  const dismissFeedbackId = useId();

  const selectedDateStr = showTime ? draftDate : value ? datePickerDayKey(value) : null;

  const updatePosition = useCallback(() => {
    if (fixedPosition == null && !triggerRef?.current) return;

    const viewportPadding = 8;
    const pickerWidth = Math.min(showTime ? 320 : 256, window.innerWidth - viewportPadding * 2);
    const pickerHeight = Math.min(showTime ? 560 : 380, window.innerHeight - viewportPadding);
    let top: number;
    let left: number;

    if (fixedPosition) {
      top = fixedPosition.y;
      left = fixedPosition.x;
    } else {
      const rect = triggerRef!.current!.getBoundingClientRect();
      top = rect.bottom + 4;
      left = rect.left;
      if (top + pickerHeight > window.innerHeight - viewportPadding) {
        top = rect.top - pickerHeight - 4;
      }
    }

    top = Math.max(4, Math.min(top, window.innerHeight - pickerHeight - 4));
    left = Math.max(
      viewportPadding,
      Math.min(left, window.innerWidth - pickerWidth - viewportPadding),
    );
    setPosition({ top, left });
  }, [fixedPosition, showTime, triggerRef]);

  useEffect(() => {
    updatePosition();
    window.addEventListener("resize", updatePosition);
    return () => window.removeEventListener("resize", updatePosition);
  }, [updatePosition]);

  const requestDismiss = useCallback(() => {
    if (mutationPendingRef.current) {
      setDismissFeedback("Save in progress. Wait for it to finish before closing the date picker.");
      return;
    }
    onClose();
  }, [onClose]);

  useClickOutside(ref, requestDismiss);
  useFocusTrap(ref, true, returnFocusTarget, triggerRef);

  // Capture Escape before parent dialogs so dismissing the picker does not also close task detail.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      requestDismiss();
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [requestDismiss]);

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((year) => year - 1);
      setViewMonth(11);
    } else {
      setViewMonth((month) => month - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((year) => year + 1);
      setViewMonth(0);
    } else {
      setViewMonth((month) => month + 1);
    }
  };

  const selectDraftDate = useCallback((dateValue: string | null) => {
    setDraftDate(dateValue);
    setDisambiguation("earlier");
  }, []);

  const commitChange = useCallback(
    (date: string | null, metadata: DatePickerChangeMetadata, activatedControl?: HTMLElement) => {
      if (mutationPendingRef.current) return;
      const focusTarget =
        activatedControl ??
        (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      setMutationError(null);
      setDismissFeedback(null);

      const finish = (result: void | TaskMutationOutcome<unknown>) => {
        if (isTaskMutationOutcome(result) && !isTaskMutationApplied(result)) {
          setDismissFeedback(null);
          setMutationError(result.message);
          requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
          return;
        }
        onClose();
      };
      const fail = (error: unknown) => {
        setDismissFeedback(null);
        setMutationError(taskMutationThrownMessage(error, "The date could not be saved."));
        requestAnimationFrame(() => focusTarget?.focus({ preventScroll: true }));
      };

      try {
        const result = onChange(date, metadata);
        if (!(result instanceof Promise)) {
          finish(result);
          return;
        }
        mutationPendingRef.current = true;
        setMutationPending(true);
        void result.then(finish, fail).finally(() => {
          mutationPendingRef.current = false;
          setMutationPending(false);
        });
      } catch (error) {
        fail(error);
      }
    },
    [onChange, onClose],
  );

  const handleDateSelect = useCallback(
    (day: number, activatedControl: HTMLElement) => {
      const dateStr = toDateStr(viewYear, viewMonth, day);
      if (showTime) {
        selectDraftDate(dateStr);
        return;
      }
      void commitChange(
        `${dateStr}T00:00:00`,
        {
          localWallTime: { year: viewYear, month: viewMonth + 1, day, hour: 0, minute: 0 },
          hasTime: false,
        },
        activatedControl,
      );
    },
    [viewYear, viewMonth, showTime, selectDraftDate, commitChange],
  );

  const handleQuickOption = (dateValue: string | null, activatedControl: HTMLElement) => {
    if (showTime) {
      selectDraftDate(dateValue);
      if (dateValue) {
        const [year, month] = dateValue.split("-").map(Number);
        setViewYear(year);
        setViewMonth(month - 1);
      }
      return;
    }
    if (!dateValue) {
      void commitChange(null, { localWallTime: null, hasTime: false }, activatedControl);
      return;
    }
    const [year, month, day] = dateValue.split("-").map(Number);
    void commitChange(
      `${dateValue}T00:00:00`,
      {
        localWallTime: { year, month, day, hour: 0, minute: 0 },
        hasTime: false,
      },
      activatedControl,
    );
  };

  const wallTime = useMemo(
    () => (draftDate ? parseLocalDateAndTime(draftDate, timeValue) : null),
    [draftDate, timeValue],
  );
  const resolution = useMemo(
    () => (wallTime ? resolveLocalWallTime(wallTime, offsetResolver) : null),
    [offsetResolver, wallTime],
  );
  const dateTimeError = useMemo(() => {
    if (!showTime || draftDate === null) return null;
    if (!wallTime) return "Enter a valid local time.";
    if (resolution?.kind === "nonexistent") {
      return "This local time does not exist because the clocks move forward. Choose another time.";
    }
    return null;
  }, [draftDate, resolution, showTime, wallTime]);
  const canApply = draftDate === null || (resolution != null && resolution.candidates.length > 0);
  const chosenCandidate =
    resolution?.candidates[
      resolution.kind === "ambiguous" && disambiguation === "later"
        ? resolution.candidates.length - 1
        : 0
    ];

  const handleApply = (activatedControl: HTMLElement) => {
    if (!showTime || !canApply) return;
    if (draftDate === null) {
      void commitChange(null, { localWallTime: null, hasTime: false }, activatedControl);
      return;
    }
    if (!chosenCandidate || !wallTime) return;
    void commitChange(
      chosenCandidate.iso,
      {
        localWallTime: wallTime,
        hasTime: wallTime.hour !== 0 || wallTime.minute !== 0,
      },
      activatedControl,
    );
  };

  const cells = getMonthDays(viewYear, viewMonth);
  const systemNow = initialState.now;
  const systemToday = toDateStr(systemNow.getFullYear(), systemNow.getMonth(), systemNow.getDate());
  const localNow = showTime
    ? instantToLocalWallTime(systemNow, offsetResolver)
    : {
        year: systemNow.getFullYear(),
        month: systemNow.getMonth() + 1,
        day: systemNow.getDate(),
        hour: systemNow.getHours(),
        minute: systemNow.getMinutes(),
      };
  const today = showTime ? localDateValue(localNow) : systemToday;
  const tomorrow = showTime
    ? addDaysToDateValue(today, 1)
    : (() => {
        const date = addDays(systemNow, 1);
        return toDateStr(date.getFullYear(), date.getMonth(), date.getDate());
      })();
  const nextWeek = showTime
    ? addDaysToDateValue(today, 7 - weekdayForDateValue(today) + 1)
    : (() => {
        const date = addDays(systemNow, 7 - systemNow.getDay() + 1);
        return toDateStr(date.getFullYear(), date.getMonth(), date.getDate());
      })();
  const monthLabel = new Date(viewYear, viewMonth).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
  });
  const resolvedTimezoneLabel = timezoneLabel ?? hostTimezoneLabel();
  const timezoneOffset = chosenCandidate?.offsetMinutes ?? offsetResolver(systemNow.getTime());
  const timezoneDescription = `${resolvedTimezoneLabel} (${formatUtcOffset(timezoneOffset)})`;

  const picker = (
    <div
      ref={ref}
      role="dialog"
      aria-modal={showTime ? "true" : "false"}
      aria-labelledby={titleId}
      aria-describedby={
        [
          showTime ? timezoneId : null,
          dateTimeError ? errorId : null,
          mutationError ? mutationErrorId : null,
          dismissFeedback ? dismissFeedbackId : null,
        ]
          .filter(Boolean)
          .join(" ") || undefined
      }
      aria-busy={mutationPending || undefined}
      data-testid="date-picker"
      className={`${usePortal ? "fixed" : "absolute right-0 mt-1"} ${
        showTime ? "flex w-80 flex-col overflow-hidden" : "w-64 overflow-y-auto overscroll-contain"
      } z-50 max-w-[calc(100vw-1rem)] max-h-[calc(100dvh-0.5rem)] rounded-lg border border-border bg-surface p-3 shadow-lg`}
      style={usePortal && position ? { top: position.top, left: position.left } : undefined}
    >
      <h2 id={titleId} className="sr-only">
        {showTime ? "Choose date and time" : "Choose date"}
      </h2>

      <div className={showTime ? "min-h-0 overflow-y-auto overscroll-contain" : undefined}>
        <div role="group" className="mb-3 flex flex-wrap gap-1.5" aria-label="Quick date options">
          <button
            type="button"
            data-autofocus={selectedDateStr ? undefined : ""}
            onClick={(event) => handleQuickOption(today, event.currentTarget)}
            disabled={mutationPending}
            className="min-h-9 rounded-md bg-surface-secondary px-2.5 py-1 text-xs text-on-surface-secondary transition-colors hover:bg-surface-tertiary"
          >
            Today
          </button>
          <button
            type="button"
            onClick={(event) => handleQuickOption(tomorrow, event.currentTarget)}
            disabled={mutationPending}
            className="min-h-9 rounded-md bg-surface-secondary px-2.5 py-1 text-xs text-on-surface-secondary transition-colors hover:bg-surface-tertiary"
          >
            Tomorrow
          </button>
          <button
            type="button"
            onClick={(event) => handleQuickOption(nextWeek, event.currentTarget)}
            disabled={mutationPending}
            className="min-h-9 rounded-md bg-surface-secondary px-2.5 py-1 text-xs text-on-surface-secondary transition-colors hover:bg-surface-tertiary"
          >
            Next week
          </button>
          <button
            type="button"
            onClick={(event) => handleQuickOption(null, event.currentTarget)}
            disabled={mutationPending}
            className="min-h-9 rounded-md bg-surface-secondary px-2.5 py-1 text-xs text-on-surface-muted transition-colors hover:bg-surface-tertiary"
          >
            No date
          </button>
        </div>

        <div id={dateLabelId} className="mb-1 text-xs font-medium text-on-surface-muted">
          Date
        </div>
        <div role="group" aria-labelledby={dateLabelId}>
          <div className="mb-2 flex items-center justify-between">
            <button
              type="button"
              onClick={prevMonth}
              disabled={mutationPending}
              aria-label="Previous month"
              className="flex min-h-10 min-w-10 items-center justify-center rounded text-on-surface-muted transition-colors hover:bg-surface-secondary hover:text-on-surface"
            >
              <ChevronLeft size={16} aria-hidden="true" />
            </button>
            <span
              id={monthLabelId}
              aria-live="polite"
              className="text-sm font-medium text-on-surface"
            >
              {monthLabel}
            </span>
            <button
              type="button"
              onClick={nextMonth}
              disabled={mutationPending}
              aria-label="Next month"
              className="flex min-h-10 min-w-10 items-center justify-center rounded text-on-surface-muted transition-colors hover:bg-surface-secondary hover:text-on-surface"
            >
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>

          <div className="mb-1 grid grid-cols-7 gap-0.5" aria-hidden="true">
            {DAYS.map((day) => (
              <div
                key={day.short}
                title={day.long}
                className="py-0.5 text-center text-xs font-medium text-on-surface-muted"
              >
                {day.short}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-0.5">
            {cells.map((day, index) => {
              if (day === null) return <div key={`empty-${index}`} aria-hidden="true" />;
              const dateStr = toDateStr(viewYear, viewMonth, day);
              const isToday = dateStr === today;
              const isSelected = dateStr === selectedDateStr;

              return (
                <button
                  type="button"
                  key={day}
                  data-date={dateStr}
                  data-autofocus={isSelected ? "" : undefined}
                  onClick={(event) => handleDateSelect(day, event.currentTarget)}
                  disabled={mutationPending}
                  aria-label={accessibleDayLabel(viewYear, viewMonth, day)}
                  aria-pressed={isSelected}
                  aria-current={isToday ? "date" : undefined}
                  className={`flex h-9 w-9 items-center justify-center rounded-md text-xs transition-colors ${
                    isSelected
                      ? "bg-accent-action text-on-accent-action"
                      : isToday
                        ? "bg-accent-action/10 font-medium text-accent-foreground"
                        : "text-on-surface hover:bg-surface-secondary"
                  }`}
                >
                  <span aria-hidden="true">{day}</span>
                </button>
              );
            })}
          </div>
        </div>

        {showTime && (
          <>
            <div className="mt-2 border-t border-border pt-2">
              <label htmlFor={timeInputId} className="text-xs font-medium text-on-surface-muted">
                Time
              </label>
              <input
                id={timeInputId}
                type="time"
                value={timeValue}
                disabled={mutationPending}
                onChange={(event) => {
                  setTimeValue(event.target.value);
                  setDisambiguation("earlier");
                }}
                aria-invalid={dateTimeError ? "true" : undefined}
                aria-describedby={`${timezoneId}${dateTimeError ? ` ${errorId}` : ""}`}
                className="mt-1 min-h-11 w-full rounded-md border border-border bg-surface-secondary px-2 py-1 text-sm text-on-surface focus:outline-none focus:ring-2 focus:ring-focus"
              />
            </div>

            <p id={timezoneId} className="mt-2 text-xs text-on-surface-muted">
              Time zone: {timezoneDescription}
            </p>

            {resolution?.kind === "ambiguous" && (
              <fieldset className="mt-2 rounded-md border border-border p-2">
                <legend className="px-1 text-xs font-medium text-on-surface">
                  This time occurs twice. Choose an offset.
                </legend>
                <div className="mt-1 space-y-1">
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs text-on-surface">
                    <input
                      type="radio"
                      name={`${timeInputId}-offset`}
                      value="earlier"
                      checked={disambiguation === "earlier"}
                      disabled={mutationPending}
                      onChange={() => setDisambiguation("earlier")}
                    />
                    Earlier ({formatUtcOffset(resolution.candidates[0].offsetMinutes)})
                  </label>
                  <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs text-on-surface">
                    <input
                      type="radio"
                      name={`${timeInputId}-offset`}
                      value="later"
                      checked={disambiguation === "later"}
                      disabled={mutationPending}
                      onChange={() => setDisambiguation("later")}
                    />
                    Later ({formatUtcOffset(resolution.candidates.at(-1)!.offsetMinutes)})
                  </label>
                </div>
              </fieldset>
            )}

            {dateTimeError && (
              <p id={errorId} role="alert" className="mt-2 text-xs text-error">
                {dateTimeError}
              </p>
            )}
          </>
        )}
      </div>

      <TaskMutationFeedback message={mutationError} id={mutationErrorId} />
      <TaskMutationFeedback
        message={dismissFeedback}
        id={dismissFeedbackId}
        className="mt-2 rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-on-surface"
      />

      {showTime && (
        <div className="-mx-3 -mb-3 mt-3 flex flex-shrink-0 justify-end gap-2 border-t border-border bg-surface px-3 py-3">
          <button
            type="button"
            onClick={requestDismiss}
            className="min-h-11 rounded-md px-3 text-sm text-on-surface-secondary hover:bg-surface-secondary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={(event) => handleApply(event.currentTarget)}
            disabled={!canApply || mutationPending}
            className="min-h-11 rounded-md bg-on-surface px-4 text-sm font-medium text-surface hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Apply
          </button>
        </div>
      )}
    </div>
  );

  return usePortal ? createPortal(picker, portalTarget ?? document.body) : picker;
}
