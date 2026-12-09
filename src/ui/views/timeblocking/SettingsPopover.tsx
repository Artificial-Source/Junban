import { Settings, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { PatchSettingsRequest } from "../../api/client";
import { civilTimeToMinutes } from "./timeblockingRange";

interface SettingsPopoverProps {
  capacityMinutes: number | null;
  workDayStart: string;
  workDayEnd: string;
  columns: number;
  gridInterval: number;
  defaultDuration: number;
  pending: boolean;
  onSave: (patch: PatchSettingsRequest) => Promise<boolean>;
  planning: NonNullable<PatchSettingsRequest["planning"]> | undefined;
  timeZone?: string | null;
  weekStart?: string | null;
}

export function SettingsPopover({
  capacityMinutes,
  workDayStart,
  workDayEnd,
  columns,
  gridInterval,
  defaultDuration,
  pending,
  onSave,
  planning,
  timeZone,
  weekStart,
}: SettingsPopoverProps) {
  const [initial, setInitial] = useState<Pick<
    SettingsPopoverProps,
    "workDayStart" | "workDayEnd" | "columns" | "gridInterval" | "defaultDuration"
  > | null>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!initial) return;
    const onPointer = (event: MouseEvent) => {
      if (!popoverRef.current?.contains(event.target as Node)) setInitial(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setInitial(null);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", onPointer);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onPointer);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [initial]);

  return (
    <div className="relative" ref={popoverRef}>
      <button
        type="button"
        ref={trigger}
        disabled={!planning}
        onClick={() => {
          setError("");
          setInitial(
            initial ? null : { workDayStart, workDayEnd, columns, gridInterval, defaultDuration },
          );
        }}
        className="rounded-md p-1.5 text-on-surface-secondary transition-colors hover:bg-surface-secondary"
        aria-label="Timeblocking settings"
        aria-expanded={!!initial}
        aria-haspopup="dialog"
        data-testid="tb-settings-trigger"
      >
        <Settings size={16} />
      </button>
      {initial && (
        <div
          role="dialog"
          aria-labelledby={titleId}
          className="absolute right-0 top-full z-50 mt-1 w-60 space-y-3 rounded-lg border border-border bg-surface p-3 shadow-lg"
          data-testid="tb-settings-popover"
        >
          <div className="flex items-center justify-between">
            <span id={titleId} className="text-sm font-medium text-on-surface">
              Settings
            </span>
            <button
              type="button"
              onClick={() => {
                setInitial(null);
                trigger.current?.focus();
              }}
              className="rounded p-0.5 text-on-surface-muted hover:bg-surface-secondary"
              aria-label="Close settings"
            >
              <X size={14} />
            </button>
          </div>
          <form
            className="space-y-2 text-xs"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!planning || pending) return;
              const data = new FormData(event.currentTarget);
              const start = civilTimeToMinutes(String(data.get("start")));
              const end = civilTimeToMinutes(String(data.get("end")));
              const endMinute = end === 0 ? 1440 : end;
              if (start === null || endMinute === null || endMinute <= start) {
                setError("Work end must be after work start.");
                return;
              }
              const patch: PatchSettingsRequest = {};
              const fields = {
                ...(start !== civilTimeToMinutes(initial.workDayStart) && {
                  work_start_minute: start,
                }),
                ...(endMinute !== civilTimeToMinutes(initial.workDayEnd) && {
                  work_end_minute: endMinute,
                }),
              };
              if (Object.keys(fields).length) patch.fields = fields;
              const choices = {
                ...(Number(data.get("columns")) !== initial.columns && {
                  columns: Number(data.get("columns")),
                }),
                ...(Number(data.get("grid")) !== initial.gridInterval && {
                  grid_interval_minutes: Number(data.get("grid")),
                }),
                ...(Number(data.get("duration")) !== initial.defaultDuration && {
                  default_duration_minutes: Number(data.get("duration")),
                }),
              };
              if (Object.keys(choices).length) patch.timeblocking = choices;
              if (!Object.keys(patch).length || (await onSave(patch))) {
                setInitial(null);
                trigger.current?.focus();
              } else setError("Settings could not be saved. Try again.");
            }}
          >
            {(
              [
                ["Work start", "start", initial.workDayStart],
                ["Work end", "end", initial.workDayEnd === "24:00" ? "00:00" : initial.workDayEnd],
              ] as const
            ).map(([label, name, value]) => (
              <label key={name} className="flex items-center justify-between gap-2">
                {label}
                <input
                  type="time"
                  name={name}
                  defaultValue={value}
                  required
                  className="rounded border border-border bg-surface px-1"
                  data-testid={`tb-setting-${name}`}
                />
              </label>
            ))}
            {(
              [
                ["Columns", "columns", initial.columns, [1, 2, 3, 4, 5, 6, 7]],
                ["Grid interval", "grid", initial.gridInterval, [15, 30, 60]],
                [
                  "Default duration",
                  "duration",
                  initial.defaultDuration,
                  [15, 30, 45, 60, 90, 120],
                ],
              ] as const
            ).map(([label, name, value, options]) => (
              <label key={name} className="flex items-center justify-between gap-2">
                {label}
                <select
                  name={name}
                  defaultValue={value}
                  className="rounded border border-border bg-surface px-1"
                  data-testid={`tb-setting-${name}`}
                >
                  {options.map((n) => (
                    <option key={n} value={n}>
                      {n}
                      {name === "columns" ? "" : " min"}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {error && (
              <p role="alert" className="text-error">
                {error}
              </p>
            )}
            <button
              disabled={pending}
              className="rounded bg-accent-action px-2 py-1 text-on-accent-action"
            >
              Save settings
            </button>
          </form>
          <dl className="space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <dt className="text-on-surface-secondary">Daily capacity</dt>
              <dd className="text-on-surface" data-testid="tb-setting-capacity">
                {capacityMinutes != null ? `${capacityMinutes} min` : "—"}
              </dd>
            </div>
            {timeZone && (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-on-surface-secondary">Time zone</dt>
                <dd className="truncate text-on-surface" title={timeZone}>
                  {timeZone}
                </dd>
              </div>
            )}
            {weekStart && (
              <div className="flex items-center justify-between gap-2">
                <dt className="text-on-surface-secondary">Week start</dt>
                <dd className="capitalize text-on-surface">{weekStart}</dd>
              </div>
            )}
          </dl>
        </div>
      )}
    </div>
  );
}
