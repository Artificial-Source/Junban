/**
 * Day/Week civil-time grid with current-time line, block/slot cards,
 * pointer create/move/resize, and drop targets for sidebar tasks.
 */
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import type { ProjectDto, TaskDto, TimeBlockDto, TimeSlotDto } from "../../api/client";
import { todayKey } from "../../lib/dates";
import { formatCivilFullDate } from "../calendar/calendarRange";
import { TimeBlockCard } from "./TimeBlockCard";
import { TimeSlotCard } from "./TimeSlotCard";
import {
  buildHourMarks,
  civilDatesInRange,
  civilTimeToMinutes,
  clampCivilRange,
  DEFAULT_BLOCK_DURATION_MINUTES,
  DEFAULT_GRID_INTERVAL_MINUTES,
  formatHourLabel,
  minutesToCivilTime,
  offsetMinutesFromPointer,
  pixelsPerHourForMode,
  MIN_BLOCK_DURATION_MINUTES,
  snapToGrid,
  type TimeblockingMode,
} from "./timeblockingRange";

function parseCivilDateSafeLocal(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

interface TimelineGridProps {
  mode: TimeblockingMode;
  rangeFrom: string;
  rangeTo: string;
  blocks: TimeBlockDto[];
  slots: TimeSlotDto[];
  tasksById: Map<string, TaskDto>;
  projectsById: Map<string, ProjectDto>;
  workDayStart: string;
  workDayEnd: string;
  gridInterval?: number;
  defaultDuration?: number;
  selectedKey: string | null;
  mutationPending?: boolean;
  phase3VisualFixture?: boolean;
  onSelect: (occurrenceKey: string | null) => void;
  onOpenBlockEditor: (occurrenceKey: string) => void;
  onOpenSlotEditor: (occurrenceKey: string) => void;
  onPaste?: (date: string, start: string) => void;
  onCreateBlock: (date: string, start: string, end: string, taskId?: string | null) => void;
  onMoveBlock: (ownerId: string, date: string, start: string, end: string) => void;
  onResizeBlock: (ownerId: string, date: string, start: string, end: string) => void;
  onResizeSlot: (ownerId: string, date: string, start: string, end: string) => void;
  onToggleTask: (taskId: string) => void;
  onRemoveSlotTask: (slotOwnerId: string, taskId: string) => void;
  onReorderSlotTask: (slotOwnerId: string, taskId: string, direction: -1 | 1) => void;
  onAppendSlotTask: (slotOwnerId: string, taskId: string) => void;
}

type DragState =
  | {
      type: "create";
      date: string;
      originMinutes: number;
      currentMinutes: number;
    }
  | {
      type: "move-block";
      occurrenceKey: string;
      ownerId: string;
      date: string;
      duration: number;
      originClientY: number;
      originStart: number;
      currentStart: number;
    }
  | {
      type: "resize-block" | "resize-slot";
      occurrenceKey: string;
      ownerId: string;
      date: string;
      edge: "start" | "end";
      originClientY: number;
      originStart: number;
      originEnd: number;
      currentStart: number;
      currentEnd: number;
    };

const DEFAULT_BLOCK_COLOR = "#6366f1";
const DEFAULT_SLOT_COLOR = "#ec4899";

export function TimelineGrid({
  mode,
  rangeFrom,
  rangeTo,
  blocks,
  slots,
  tasksById,
  projectsById,
  workDayStart,
  workDayEnd,
  gridInterval = DEFAULT_GRID_INTERVAL_MINUTES,
  defaultDuration = DEFAULT_BLOCK_DURATION_MINUTES,
  selectedKey,
  mutationPending = false,
  phase3VisualFixture = false,
  onSelect,
  onOpenBlockEditor,
  onOpenSlotEditor,
  onPaste,
  onCreateBlock,
  onMoveBlock,
  onResizeBlock,
  onResizeSlot,
  onToggleTask,
  onRemoveSlotTask,
  onReorderSlotTask,
  onAppendSlotTask,
}: TimelineGridProps) {
  const workStart = civilTimeToMinutes(workDayStart) ?? 9 * 60;
  const workEnd = civilTimeToMinutes(workDayEnd) ?? 17 * 60;
  const pxPerHour = pixelsPerHourForMode(mode);
  const totalHeight = ((workEnd - workStart) / 60) * pxPerHour;
  const dates = useMemo(() => civilDatesInRange(rangeFrom, rangeTo), [rangeFrom, rangeTo]);
  const hourMarks = useMemo(
    () => buildHourMarks(workStart, workEnd, pxPerHour),
    [workStart, workEnd, pxPerHour],
  );
  const [nowOffset, setNowOffset] = useState<number | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const disposeDragRef = useRef<(() => void) | null>(null);
  const shortcutHintId = useId();
  const today = todayKey();

  useEffect(() => {
    const update = () => {
      const now = new Date();
      if (todayKey(now) !== today) {
        setNowOffset(null);
        return;
      }
      if (!dates.includes(today)) {
        setNowOffset(null);
        return;
      }
      const minutes = now.getHours() * 60 + now.getMinutes();
      if (minutes < workStart || minutes > workEnd) {
        setNowOffset(null);
        return;
      }
      setNowOffset(((minutes - workStart) / 60) * pxPerHour);
    };
    update();
    const timer = window.setInterval(update, 30_000);
    return () => window.clearInterval(timer);
  }, [dates, today, workStart, workEnd, pxPerHour]);

  useEffect(() => () => disposeDragRef.current?.(), []);

  function creationRange(origin: number, current: number) {
    if (current === origin) {
      return clampCivilRange(origin, origin + defaultDuration, workStart, workEnd, {
        minDuration: defaultDuration,
        gridInterval: 1,
      });
    }
    return clampCivilRange(
      Math.min(origin, current),
      Math.max(origin, current),
      workStart,
      workEnd,
      { gridInterval },
    );
  }

  function beginDrag(event: ReactPointerEvent, initial: DragState) {
    if (mutationPending || disposeDragRef.current || !event.isPrimary || event.button !== 0) {
      return;
    }

    const element = event.currentTarget;
    const pointerId = event.pointerId;
    const listeners = new AbortController();
    const options = { signal: listeners.signal, capture: true };
    let current = initial;

    const dispose = () => {
      disposeDragRef.current = null;
      listeners.abort();
      if (element.hasPointerCapture?.(pointerId)) {
        element.releasePointerCapture(pointerId);
      }
    };

    const cancel = () => {
      dispose();
      setDrag(null);
    };

    const preview = (next: DragState) => {
      current = next;
      setDrag(next);
    };

    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return;
      if (current.type === "create") {
        const minutes = offsetMinutesFromPointer(
          move.clientY,
          element.getBoundingClientRect().top,
          workStart,
          pxPerHour,
          gridInterval,
        );
        if (minutes !== current.currentMinutes) preview({ ...current, currentMinutes: minutes });
        return;
      }

      const deltaMinutes = ((move.clientY - current.originClientY) / pxPerHour) * 60;
      if (current.type === "move-block") {
        const nextStart = current.originStart + deltaMinutes;
        const { start } = clampCivilRange(
          nextStart,
          nextStart + current.duration,
          workStart,
          workEnd,
          { minDuration: current.duration, gridInterval },
        );
        if (start !== current.currentStart) preview({ ...current, currentStart: start });
        return;
      }

      const movingStart = current.edge === "start";
      const origin = movingStart ? current.originStart : current.originEnd;
      const snapped = workStart + snapToGrid(origin - workStart + deltaMinutes, gridInterval);
      const start = movingStart
        ? Math.max(workStart, Math.min(snapped, current.originEnd - MIN_BLOCK_DURATION_MINUTES))
        : current.originStart;
      const end = movingStart
        ? current.originEnd
        : Math.min(workEnd, Math.max(current.originStart + MIN_BLOCK_DURATION_MINUTES, snapped));
      if (start !== current.currentStart || end !== current.currentEnd) {
        preview({ ...current, currentStart: start, currentEnd: end });
      }
    };

    const onUp = (up: PointerEvent) => {
      if (up.pointerId !== pointerId) return;
      cancel();
      if (!element.isConnected) return;

      if (current.type === "create") {
        const clamped = creationRange(current.originMinutes, current.currentMinutes);
        onCreateBlock(
          current.date,
          minutesToCivilTime(clamped.start),
          minutesToCivilTime(clamped.end),
        );
      } else if (current.type === "move-block") {
        if (current.currentStart === current.originStart) return;
        onMoveBlock(
          current.ownerId,
          current.date,
          minutesToCivilTime(current.currentStart),
          minutesToCivilTime(current.currentStart + current.duration),
        );
      } else {
        if (
          current.currentStart === current.originStart &&
          current.currentEnd === current.originEnd
        ) {
          return;
        }
        const resize = current.type === "resize-block" ? onResizeBlock : onResizeSlot;
        resize(
          current.ownerId,
          current.date,
          minutesToCivilTime(current.currentStart),
          minutesToCivilTime(current.currentEnd),
        );
      }
    };

    if (initial.type !== "create") event.preventDefault();
    element.setPointerCapture?.(pointerId);
    disposeDragRef.current = dispose;
    setDrag(initial);

    // Keep one listener set for the captured pointer, independent of preview renders.
    window.addEventListener("pointermove", onMove, options);
    window.addEventListener("pointerup", onUp, options);
    window.addEventListener(
      "pointercancel",
      (cancelled) => {
        if (cancelled.pointerId === pointerId) cancel();
      },
      options,
    );
    window.addEventListener(
      "lostpointercapture",
      (lost) => {
        if (lost.pointerId === pointerId && (lost.target === element || !element.isConnected)) {
          cancel();
        }
      },
      options,
    );
    window.addEventListener("blur", cancel, { signal: listeners.signal });
    window.addEventListener(
      "keydown",
      (key) => {
        if (key.key !== "Escape") return;
        key.preventDefault();
        key.stopPropagation();
        cancel();
      },
      options,
    );
  }

  const blockColor = (block: TimeBlockDto): string => {
    if (block.color) return block.color;
    if (block.task_id) {
      const task = tasksById.get(block.task_id);
      if (task?.project_id) {
        const project = projectsById.get(task.project_id);
        if (project?.color) return project.color;
      }
    }
    return DEFAULT_BLOCK_COLOR;
  };

  const slotColor = (slot: TimeSlotDto): string => {
    if (slot.color) return slot.color;
    if (slot.project_id) {
      const project = projectsById.get(slot.project_id);
      if (project?.color) return project.color;
    }
    return DEFAULT_SLOT_COLOR;
  };

  const previewFor = (occurrenceKey: string) => {
    if (!drag) return null;
    if (drag.type === "move-block" && drag.occurrenceKey === occurrenceKey) {
      return {
        start: minutesToCivilTime(drag.currentStart),
        end: minutesToCivilTime(drag.currentStart + drag.duration),
      };
    }
    if (
      (drag.type === "resize-block" || drag.type === "resize-slot") &&
      drag.occurrenceKey === occurrenceKey
    ) {
      return {
        start: minutesToCivilTime(drag.currentStart),
        end: minutesToCivilTime(drag.currentEnd),
      };
    }
    return null;
  };
  const creating =
    drag?.type === "create" ? creationRange(drag.originMinutes, drag.currentMinutes) : null;

  return (
    // Focusable so its single-key shortcuts work only while the schedule has focus.
    <div
      role="group"
      aria-label="Schedule"
      aria-describedby={shortcutHintId}
      aria-keyshortcuts="1 2 3 4 5 6 7 T ArrowLeft ArrowRight"
      tabIndex={0}
      className="relative top-px mr-6 min-h-0 min-w-0 flex-1 overflow-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-focus [&_[data-resize-edge]]:[touch-action:pan-x_pinch-zoom]"
      data-testid="timeblocking-timeline"
      data-mode={mode}
    >
      <p id={shortcutHintId} className="sr-only">
        Keys 1 to 7 show that many days, T shows today, and Left or Right arrow shows the previous
        or next days. On a selected block, Up or Down arrow moves it, Shift with Up or Down resizes
        it, Enter edits it and Delete removes it.
      </p>
      <div
        className={
          mode === "week"
            ? "min-w-[var(--mobile-width)] sm:min-w-[var(--desktop-width)]"
            : undefined
        }
        style={
          {
            "--mobile-width": `${dates.length * 80 + 40}px`,
            "--desktop-width": `${dates.length * 120 + 56}px`,
          } as React.CSSProperties
        }
      >
        {mode === "week" && (
          <div className="sticky top-0 z-30 flex border-b border-border bg-surface">
            <div className="w-10 shrink-0 sm:w-14" />
            {dates.map((date) => {
              const local = parseCivilDateSafeLocal(date);
              const isToday = date === today;
              const weekend = local ? local.getDay() === 0 || local.getDay() === 6 : false;
              const label = local
                ? `${local.toLocaleDateString("en-US", { weekday: "short" })} ${local.getDate()}`
                : date;
              return (
                <div
                  key={date}
                  data-testid={`column-header-${date}`}
                  className={`min-w-[80px] flex-1 border-l border-border px-1 py-2 text-center text-xs font-medium sm:min-w-[120px] sm:text-sm ${
                    isToday
                      ? "bg-accent-action/10 text-accent-foreground"
                      : weekend
                        ? "text-on-surface-muted opacity-60"
                        : "text-on-surface"
                  }`}
                >
                  {label}
                </div>
              );
            })}
          </div>
        )}

        <div
          className="relative flex"
          style={{
            height: totalHeight,
          }}
        >
          <div
            role="list"
            aria-label="Hours"
            className={`relative w-10 shrink-0 ${mode === "week" ? "sm:w-14" : "sm:w-16"}`}
          >
            {hourMarks.map(({ hour, top }) => (
              <div
                role="listitem"
                key={hour}
                className="absolute right-1 -translate-y-1/2 text-[0.625rem] text-on-surface-muted sm:right-2 sm:text-xs"
                style={{ top }}
              >
                {formatHourLabel(hour)}
              </div>
            ))}
          </div>

          {dates.map((date) => {
            const dayBlocks = blocks.filter((block) => block.date === date);
            const daySlots = slots.filter((slot) => slot.date === date);
            return (
              <div
                key={date}
                role="group"
                aria-label={formatCivilFullDate(date)}
                data-timeline-date={date}
                data-testid={`timeline-column-${date}`}
                className="relative min-w-[80px] flex-1 border-l border-border sm:min-w-[120px]"
                style={{ height: totalHeight }}
                onContextMenu={(event) => {
                  if (!onPaste || (event.target as HTMLElement).closest("[data-occurrence-key]"))
                    return;
                  event.preventDefault();
                  const minutes = offsetMinutesFromPointer(
                    event.clientY,
                    event.currentTarget.getBoundingClientRect().top,
                    workStart,
                    pxPerHour,
                    gridInterval,
                  );
                  onPaste(date, minutesToCivilTime(Math.min(minutes, workEnd - 1)));
                }}
                onPointerDown={(event) => {
                  if ((event.target as HTMLElement).closest("[data-occurrence-key]")) return;
                  const rect = event.currentTarget.getBoundingClientRect();
                  const minutes = offsetMinutesFromPointer(
                    event.clientY,
                    rect.top,
                    workStart,
                    pxPerHour,
                    gridInterval,
                  );
                  beginDrag(event, {
                    type: "create",
                    date,
                    originMinutes: minutes,
                    currentMinutes: minutes,
                  });
                }}
                onDragOver={(event) => {
                  if (event.dataTransfer.types.includes("application/x-junban-task-id")) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                  }
                }}
                onDrop={(event) => {
                  const taskId = event.dataTransfer.getData("application/x-junban-task-id");
                  if (!taskId) return;
                  event.preventDefault();
                  const rect = event.currentTarget.getBoundingClientRect();
                  const startMin = offsetMinutesFromPointer(
                    event.clientY,
                    rect.top,
                    workStart,
                    pxPerHour,
                    gridInterval,
                  );
                  const task = tasksById.get(taskId);
                  const duration = task?.estimated_minutes ?? defaultDuration;
                  const clamped = clampCivilRange(
                    startMin,
                    startMin + duration,
                    workStart,
                    workEnd,
                    {
                      gridInterval: 1,
                      minDuration: duration,
                    },
                  );
                  onCreateBlock(
                    date,
                    minutesToCivilTime(clamped.start),
                    minutesToCivilTime(clamped.end),
                    taskId,
                  );
                }}
              >
                {Array.from(
                  { length: Math.ceil((workEnd - workStart) / gridInterval) },
                  (_, index) => {
                    const minutes = workStart + index * gridInterval;
                    const isHour = minutes % 60 === 0;
                    return (
                      <div
                        key={minutes}
                        className={`border-b ${isHour ? "border-border" : "border-border/30"}`}
                        style={{
                          height: (Math.min(gridInterval, workEnd - minutes) / 60) * pxPerHour,
                        }}
                      />
                    );
                  },
                )}

                {daySlots.map((slot) => {
                  const preview = previewFor(slot.occurrence_key);
                  const display = preview ? { ...slot, ...preview } : slot;
                  return (
                    <TimeSlotCard
                      key={slot.occurrence_key}
                      slot={display}
                      tasksById={tasksById}
                      pixelsPerHour={pxPerHour}
                      workDayStart={workDayStart}
                      color={slotColor(slot)}
                      selected={selectedKey === slot.occurrence_key}
                      mutationPending={mutationPending}
                      phase3VisualFixture={phase3VisualFixture}
                      onSelect={onSelect}
                      onOpenEditor={onOpenSlotEditor}
                      onToggleTask={onToggleTask}
                      onRemoveTask={onRemoveSlotTask}
                      onMoveTask={onReorderSlotTask}
                      onDropTask={onAppendSlotTask}
                      onResizePointerDown={(occurrenceKey, edge, event) => {
                        const start = civilTimeToMinutes(slot.start) ?? workStart;
                        const end = civilTimeToMinutes(slot.end) ?? start + 60;
                        beginDrag(event, {
                          type: "resize-slot",
                          occurrenceKey,
                          ownerId: slot.id,
                          date: slot.date,
                          edge,
                          originClientY: event.clientY,
                          originStart: start,
                          originEnd: end,
                          currentStart: start,
                          currentEnd: end,
                        });
                      }}
                    />
                  );
                })}

                {dayBlocks.map((block) => {
                  const preview = previewFor(block.occurrence_key);
                  const display = preview ? { ...block, ...preview } : block;
                  const task = block.task_id ? tasksById.get(block.task_id) : undefined;
                  return (
                    <TimeBlockCard
                      key={block.occurrence_key}
                      block={display}
                      pixelsPerHour={pxPerHour}
                      workDayStart={workDayStart}
                      color={blockColor(block)}
                      taskStatus={task?.status}
                      selected={selectedKey === block.occurrence_key}
                      onSelect={onSelect}
                      onOpenEditor={onOpenBlockEditor}
                      onResizePointerDown={(occurrenceKey, edge, event) => {
                        const start = civilTimeToMinutes(block.start) ?? workStart;
                        const end = civilTimeToMinutes(block.end) ?? start + 30;
                        beginDrag(event, {
                          type: "resize-block",
                          occurrenceKey,
                          ownerId: block.id,
                          date: block.date,
                          edge,
                          originClientY: event.clientY,
                          originStart: start,
                          originEnd: end,
                          currentStart: start,
                          currentEnd: end,
                        });
                      }}
                      onMovePointerDown={(occurrenceKey, event) => {
                        const start = civilTimeToMinutes(block.start) ?? workStart;
                        const end = civilTimeToMinutes(block.end) ?? start + 30;
                        beginDrag(event, {
                          type: "move-block",
                          occurrenceKey,
                          ownerId: block.id,
                          date: block.date,
                          duration: end - start,
                          originClientY: event.clientY,
                          originStart: start,
                          currentStart: start,
                        });
                      }}
                    />
                  );
                })}

                {creating && drag?.date === date && (
                  <div
                    className="pointer-events-none absolute left-1 right-1 z-30 rounded-md border border-dashed border-accent-action bg-accent-action/15"
                    style={{
                      top: ((creating.start - workStart) / 60) * pxPerHour,
                      height: Math.max(((creating.end - creating.start) / 60) * pxPerHour, 16),
                    }}
                    data-testid="create-preview"
                  />
                )}

                {nowOffset !== null && date === today && (
                  <div
                    className="pointer-events-none absolute left-0 right-0 z-20 flex items-center"
                    style={{ top: nowOffset }}
                    data-testid="current-time-indicator"
                  >
                    <div className="h-2.5 w-2.5 flex-shrink-0 -ml-1.5 rounded-full bg-error" />
                    <div className="h-0.5 flex-1 bg-error" />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
