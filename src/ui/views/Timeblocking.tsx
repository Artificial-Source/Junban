import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  ListPlus,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Sparkles,
} from "lucide-react";
import {
  ApiError,
  appendTimeSlotTask,
  createTimeBlock,
  createTimeSlot,
  deleteTimeBlock,
  deleteTimeSlot,
  getTemporalSettings,
  listTimeBlocks,
  listTimeSlots,
  moveTimeBlock,
  patchTimeBlock,
  patchTimeSlot,
  previewReplanTimeBlocks,
  removeTimeSlotTask,
  replaceTimeSlotTasks,
  replanTimeBlocks,
  resizeTimeBlock,
  type MutationResponse,
  type PatchSettingsRequest,
  type PatchTimeBlockRequest,
  type ProjectDto,
  type ReplanTimeBlocksActionDto,
  type ReplanTimeBlocksPreviewResponse,
  type TaskDto,
  type TemporalSettingsResponse,
  type TimeBlockDto,
  type TimeSlotDto,
} from "../api/client";
import { ViewSkeleton } from "../components/Skeleton";
import { TaskPagination } from "../components/TaskList";
import { useWorkspace } from "../context/WorkspaceContext";
import { useTaskMutations, type ToggleTask } from "../hooks/useTaskMutations";
import { useViewTasks } from "../hooks/useViewTasks";
import { todayKey } from "../lib/dates";
import { isVisualFixture } from "../lib/visualFixture";
import { VIEW_HEADING_ID } from "../lib/pageTitle";
import { toCivilDateKey } from "./calendar/calendarRange";
import {
  BlockEditorDialog,
  blockToEditorValues,
  createDraftValues,
  slotToEditorValues,
  type BlockEditorValues,
} from "./timeblocking/BlockEditorDialog";
import { ReplanBanner } from "./timeblocking/ReplanBanner";
import { CurrentBlockFocus } from "./timeblocking/CurrentBlockFocus";
import { ScheduleReview } from "./timeblocking/ScheduleReview";
import { SettingsPopover } from "./timeblocking/SettingsPopover";
import { TaskSidebar } from "./timeblocking/TaskSidebar";
import { TimelineGrid } from "./timeblocking/TimelineGrid";
import {
  civilDatesInRange,
  civilTimeToMinutes,
  DEFAULT_BLOCK_DURATION_MINUTES,
  DEFAULT_GRID_INTERVAL_MINUTES,
  DEFAULT_WORK_DAY_END,
  DEFAULT_WORK_DAY_START,
  formatTimeblockingRangeLabel,
  minutesToCivilTime,
  timeblockingRequestRange,
} from "./timeblocking/timeblockingRange";

interface TimeblockingProps {
  onSelectTask?: (id: string) => void;
  onToggleTask?: ToggleTask;
}

const emptyRange = { from: "", to: "", blocks: [] as TimeBlockDto[], slots: [] as TimeSlotDto[] };

export function Timeblocking({ onSelectTask, onToggleTask }: TimeblockingProps) {
  const {
    catalog,
    runMutation,
    settings: appSettings,
    saveSettings,
    registerTaskEventHandler,
    registerTaskResyncHandler,
  } = useWorkspace();
  const { completeTask, uncompleteTask } = useTaskMutations();
  const taskQuery = useViewTasks({ status: "pending", limit: 100 });

  const [preferencesPending, setPreferencesPending] = useState(false);
  const [clipboard, setClipboard] = useState<TimeBlockDto | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const [loadedRange, setLoadedRange] = useState(emptyRange);
  const [replanPreview, setReplanPreview] = useState<ReplanTimeBlocksPreviewResponse | null>(null);
  const [replanUnavailable, setReplanUnavailable] = useState<string | null>(null);
  const [settings, setSettings] = useState<TemporalSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [mutationPending, setMutationPending] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [editor, setEditor] = useState<BlockEditorValues | null>(null);
  const [liveMessage, setLiveMessage] = useState("");
  const liveRegionId = useId();
  const requestSeq = useRef(0);
  const mutationPendingRef = useRef(false);
  const readRevision = useRef(0);

  const configuredWorkHours = appSettings?.planning.work_hours;
  const workDayStart = configuredWorkHours
    ? minutesToCivilTime(configuredWorkHours.start_minute)
    : DEFAULT_WORK_DAY_START;
  const workDayEnd = configuredWorkHours
    ? configuredWorkHours.end_minute === 1440
      ? "24:00"
      : minutesToCivilTime(configuredWorkHours.end_minute)
    : DEFAULT_WORK_DAY_END;
  const columns = appSettings?.timeblocking?.columns ?? 1;
  const mode = columns === 1 ? "day" : "week";
  const gridInterval =
    appSettings?.timeblocking?.grid_interval_minutes ?? DEFAULT_GRID_INTERVAL_MINUTES;
  const defaultDuration =
    appSettings?.timeblocking?.default_duration_minutes ?? DEFAULT_BLOCK_DURATION_MINUTES;
  const phase3VisualFixture = __JUNBAN_QA__ && isVisualFixture(window.location.search, "phase-3");

  const range = useMemo(
    () => timeblockingRequestRange(selectedDate, columns),
    [selectedDate, columns],
  );
  const { blocks, slots } =
    loadedRange.from === range.from && loadedRange.to === range.to ? loadedRange : emptyRange;
  const navigate = useCallback(
    (direction: -1 | 0 | 1) => {
      setSelectedKey(null);
      setSelectedDate((date) => {
        if (direction === 0) return new Date();
        const next = new Date(date);
        next.setDate(next.getDate() + direction * columns);
        return next;
      });
    },
    [columns],
  );
  const persist = useCallback(
    async (patch: PatchSettingsRequest) => {
      if (preferencesPending || !appSettings) return false;
      setPreferencesPending(true);
      try {
        await saveSettings(patch);
        setMutationError(null);
        return true;
      } catch (caught) {
        setMutationError(
          caught instanceof ApiError ? caught.message : "Could not save timeline settings.",
        );
        return false;
      } finally {
        setPreferencesPending(false);
      }
    },
    [preferencesPending, appSettings, saveSettings],
  );
  const changeColumns = useCallback(
    (count: number) => {
      if (count !== columns) void persist({ timeblocking: { columns: count } });
    },
    [columns, persist],
  );

  const projects = catalog?.projects ?? [];
  const projectsById = useMemo(() => {
    const map = new Map<string, ProjectDto>();
    for (const project of catalog?.projects ?? []) map.set(project.id, project);
    return map;
  }, [catalog?.projects]);

  const tasksById = useMemo(() => {
    const map = new Map<string, TaskDto>();
    for (const task of taskQuery.tasks) map.set(task.id, task);
    return map;
  }, [taskQuery.tasks]);

  const scheduledTaskIds = useMemo(() => {
    const ids = new Set<string>();
    for (const block of blocks) {
      if (block.task_id) ids.add(block.task_id);
    }
    for (const slot of slots) {
      for (const taskId of slot.task_ids ?? []) ids.add(taskId);
    }
    return ids;
  }, [blocks, slots]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++requestSeq.current;
      setLoading(true);
      setError(null);
      try {
        // Blocks support inclusive from/to. Slots are single-date in the typed API,
        // so fan out one request per civil day in the visible window.
        const slotDates = civilDatesInRange(range.from, range.to);
        const [blockPage, slotPages, temporal] = await Promise.all([
          listTimeBlocks({ from: range.from, to: range.to }),
          Promise.all(slotDates.map((date) => listTimeSlots({ date }))),
          getTemporalSettings(),
        ]);
        if (seq !== requestSeq.current || signal?.aborted) return;
        const mergedSlots = new Map<string, TimeSlotDto>();
        let revision = blockPage.revision;
        for (const page of slotPages) {
          revision = Math.min(revision, page.revision);
          for (const item of page.time_slots) mergedSlots.set(item.occurrence_key, item);
        }
        readRevision.current = revision;
        setLoadedRange({
          from: range.from,
          to: range.to,
          blocks: blockPage.time_blocks,
          slots: [...mergedSlots.values()],
        });
        setSettings(temporal);

        try {
          const preview = await previewReplanTimeBlocks();
          if (seq !== requestSeq.current || signal?.aborted) return;
          setReplanPreview(preview);
          setReplanUnavailable(null);
        } catch (caught) {
          if (seq !== requestSeq.current || signal?.aborted) return;
          setReplanPreview(null);
          setReplanUnavailable(
            caught instanceof ApiError && caught.status === 413
              ? "Automatic replan is unavailable because more than 500 past blocks need attention. Review or remove some blocks first."
              : "Automatic replan is temporarily unavailable. Your schedule is still available.",
          );
        }
      } catch (caught) {
        if (seq !== requestSeq.current || signal?.aborted) return;
        setError(caught instanceof ApiError ? caught.message : "Could not load timeblocking.");
        setLoadedRange(emptyRange);
        setReplanPreview(null);
        setReplanUnavailable(null);
      } finally {
        if (seq === requestSeq.current && !signal?.aborted) setLoading(false);
      }
    },
    [range.from, range.to],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    let timer: number | undefined;
    let changed = 0;
    const unsubscribe = registerTaskEventHandler((event, provisional) => {
      if (
        provisional ||
        (!event.affected.time_block_ids?.length && !event.affected.time_slot_ids?.length)
      )
        return;
      changed = Math.max(changed, event.revision);
      if (changed <= readRevision.current || timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        if (changed > readRevision.current) void load();
      }, 100);
    });
    const resync = registerTaskResyncHandler(() => load());
    return () => {
      unsubscribe();
      resync();
      window.clearTimeout(timer);
    };
  }, [load, registerTaskEventHandler, registerTaskResyncHandler]);

  const runTbMutation = useCallback(
    async (
      label: string,
      execute: (operationId: string) => Promise<MutationResponse>,
    ): Promise<boolean> => {
      if (mutationPendingRef.current) return false;
      mutationPendingRef.current = true;
      setMutationPending(true);
      setMutationError(null);
      try {
        const result = await runMutation((operationId) => execute(operationId), {
          successToast: label,
        });
        if (!result) {
          setMutationError("The timeblocking change failed. Refreshed current data; try again.");
          setLiveMessage("Timeblocking change failed. Current data refreshed.");
          await load();
          return false;
        }
        await load();
        setLiveMessage(label);
        return true;
      } catch (caught) {
        const message =
          caught instanceof ApiError ? caught.message : "The timeblocking change failed.";
        setMutationError(message);
        setLiveMessage(message);
        return false;
      } finally {
        mutationPendingRef.current = false;
        setMutationPending(false);
      }
    },
    [runMutation, load],
  );

  const handleCreateBlock = useCallback(
    (date: string, start: string, end: string, taskId?: string | null) => {
      const task = taskId ? tasksById.get(taskId) : undefined;
      const title = task?.title?.trim() || "New block";
      const color = task?.project_id ? projectsById.get(task.project_id)?.color : undefined;
      void runTbMutation("Create time block", (operationId) =>
        createTimeBlock(
          {
            title,
            date,
            start,
            end,
            ...(taskId ? { task_id: taskId } : {}),
            ...(color ? { color } : {}),
          },
          operationId,
        ),
      );
    },
    [tasksById, projectsById, runTbMutation],
  );

  const handleSaveEditor = useCallback(
    async (values: BlockEditorValues): Promise<boolean> => {
      const label =
        values.kind === "slot"
          ? values.ownerId
            ? "Update time slot"
            : "Create time slot"
          : values.ownerId
            ? "Update time block"
            : "Create time block";
      const ok = await runTbMutation(label, async (operationId) => {
        if (values.kind === "slot") {
          if (values.ownerId) {
            return patchTimeSlot(
              values.ownerId,
              {
                title: values.title,
                date: values.date,
                start: values.start,
                end: values.end,
                color: values.color,
                project_id: values.projectId,
                recurrence_rule: values.recurrenceRule,
              },
              operationId,
            );
          }
          return createTimeSlot(
            {
              title: values.title,
              date: values.date,
              start: values.start,
              end: values.end,
              color: values.color,
              project_id: values.projectId,
              recurrence_rule: values.recurrenceRule,
            },
            operationId,
          );
        }
        if (values.ownerId) {
          const patch: PatchTimeBlockRequest = {
            title: values.title,
            color: values.color,
            locked: values.locked,
            task_id: values.taskId,
            slot_id: values.slotId,
            recurrence_rule: values.recurrenceRule,
          };
          if (!editor || values.date !== editor.date) patch.date = values.date;
          if (!editor || values.start !== editor.start) patch.start = values.start;
          if (!editor || values.end !== editor.end) patch.end = values.end;
          return patchTimeBlock(values.ownerId, patch, operationId);
        }
        return createTimeBlock(
          {
            title: values.title,
            ...(values.timeZone && { time_zone: values.timeZone }),
            date: values.date,
            start: values.start,
            end: values.end,
            color: values.color,
            locked: values.locked,
            task_id: values.taskId,
            slot_id: values.slotId,
            recurrence_rule: values.recurrenceRule,
          },
          operationId,
        );
      });
      if (ok) setEditor(null);
      return ok;
    },
    [runTbMutation, editor],
  );

  const handleDeleteEditor = useCallback(
    async (values: BlockEditorValues): Promise<boolean> => {
      if (!values.ownerId) return false;
      const ok = await runTbMutation(
        values.kind === "slot" ? "Delete time slot" : "Delete time block",
        async (operationId) =>
          values.kind === "slot"
            ? deleteTimeSlot(values.ownerId!, operationId)
            : deleteTimeBlock(values.ownerId!, operationId),
      );
      if (ok) {
        setEditor(null);
        setSelectedKey(null);
      }
      return ok;
    },
    [runTbMutation],
  );

  const handleMoveBlock = useCallback(
    (ownerId: string, _date: string, start: string, end: string) => {
      void runTbMutation("Move time block", (operationId) =>
        moveTimeBlock(ownerId, { start, end }, operationId),
      );
    },
    [runTbMutation],
  );

  const handleResizeBlock = useCallback(
    (ownerId: string, _date: string, start: string, end: string) => {
      void runTbMutation("Resize time block", (operationId) =>
        resizeTimeBlock(ownerId, { start, end }, operationId),
      );
    },
    [runTbMutation],
  );

  const handleResizeSlot = useCallback(
    (ownerId: string, date: string, start: string, end: string) => {
      void runTbMutation("Resize time slot", (operationId) =>
        patchTimeSlot(ownerId, { date, start, end }, operationId),
      );
    },
    [runTbMutation],
  );

  const handleAppendSlotTask = useCallback(
    (slotOwnerId: string, taskId: string) => {
      void runTbMutation("Add task to slot", (operationId) =>
        appendTimeSlotTask(slotOwnerId, { task_id: taskId }, operationId),
      );
    },
    [runTbMutation],
  );

  const handleRemoveSlotTask = useCallback(
    (slotOwnerId: string, taskId: string) => {
      void runTbMutation("Remove task from slot", (operationId) =>
        removeTimeSlotTask(slotOwnerId, taskId, operationId),
      );
    },
    [runTbMutation],
  );

  const handleReorderSlotTask = useCallback(
    (slotOwnerId: string, taskId: string, direction: -1 | 1) => {
      const slot = slots.find((item) => item.id === slotOwnerId);
      if (!slot) return;
      const ids = [...(slot.task_ids ?? [])];
      const index = ids.indexOf(taskId);
      const next = index + direction;
      if (index < 0 || next < 0 || next >= ids.length) return;
      const copy = [...ids];
      const [moved] = copy.splice(index, 1);
      copy.splice(next, 0, moved!);
      void runTbMutation("Reorder slot tasks", (operationId) =>
        replaceTimeSlotTasks(slotOwnerId, { task_ids: copy }, operationId),
      );
    },
    [slots, runTbMutation],
  );

  const handleToggleTask = useCallback(
    async (taskId: string) => {
      const task = tasksById.get(taskId);
      if (!task) return;
      if (onToggleTask) {
        await onToggleTask(taskId, task.status);
        return;
      }
      if (task.status === "completed") await uncompleteTask(taskId);
      else await completeTask(taskId);
      taskQuery.reload();
    },
    [onToggleTask, tasksById, completeTask, uncompleteTask, taskQuery],
  );

  const handleReplan = useCallback(
    async (action: ReplanTimeBlocksActionDto): Promise<boolean> => {
      const labels: Record<ReplanTimeBlocksActionDto, string> = {
        move_to_today: "Replan blocks to today",
        move_to_tomorrow: "Replan blocks to tomorrow",
        delete: "Delete past unlocked blocks",
      };
      if (!replanPreview) return false;
      return runTbMutation(labels[action], (operationId) =>
        replanTimeBlocks(
          {
            action,
            expected_as_of_date: replanPreview.as_of_date,
            expected_candidate_ids: replanPreview.candidate_ids,
          },
          operationId,
        ),
      );
    },
    [runTbMutation, replanPreview],
  );

  const selectedBlock = blocks.find((block) => block.occurrence_key === selectedKey) ?? null;
  const selectedSlot = slots.find((slot) => slot.occurrence_key === selectedKey) ?? null;

  const copy = useCallback(() => {
    if (!selectedBlock) return;
    setClipboard(selectedBlock);
    setLiveMessage(`Copied ${selectedBlock.title}. Choose Paste block to set a date and time.`);
  }, [selectedBlock]);
  const paste = useCallback(
    (date = toCivilDateKey(selectedDate), start = clipboard?.start) => {
      if (!clipboard || !start) return;
      const duration = civilTimeToMinutes(clipboard.end)! - civilTimeToMinutes(clipboard.start)!;
      setEditor({
        ...createDraftValues({
          kind: "block",
          date,
          start,
          end: minutesToCivilTime(civilTimeToMinutes(start)! + duration),
          title: clipboard.title,
          taskId: clipboard.task_id,
        }),
        color: clipboard.color ?? null,
        timeZone: clipboard.time_zone,
      });
    },
    [clipboard, selectedDate],
  );
  const duplicate = useCallback(() => {
    if (!selectedBlock) return;
    const start = civilTimeToMinutes(selectedBlock.end)!;
    const end = start + start - civilTimeToMinutes(selectedBlock.start)!;
    if (end >= 1440) {
      setMutationError(
        "There is not enough time left in this day. Copy and paste the block on another date.",
      );
      return;
    }
    void runTbMutation("Duplicate time block", (operationId) =>
      createTimeBlock(
        {
          title: selectedBlock.title,
          task_id: selectedBlock.task_id,
          color: selectedBlock.color,
          time_zone: selectedBlock.time_zone,
          date: selectedBlock.date,
          start: minutesToCivilTime(start),
          end: minutesToCivilTime(end),
        },
        operationId,
      ),
    );
  }, [selectedBlock, runTbMutation]);

  const nudgeSelected = useCallback(
    (deltaMinutes: number, resizeEdge: "start" | "end" | null = null) => {
      if (selectedBlock) {
        const start = civilTimeToMinutes(selectedBlock.start) ?? 0;
        const end = civilTimeToMinutes(selectedBlock.end) ?? start + 30;
        if (resizeEdge === "start") {
          handleResizeBlock(
            selectedBlock.id,
            selectedBlock.date,
            minutesToCivilTime(start + deltaMinutes),
            minutesToCivilTime(end),
          );
        } else if (resizeEdge === "end") {
          handleResizeBlock(
            selectedBlock.id,
            selectedBlock.date,
            minutesToCivilTime(start),
            minutesToCivilTime(end + deltaMinutes),
          );
        } else {
          handleMoveBlock(
            selectedBlock.id,
            selectedBlock.date,
            minutesToCivilTime(start + deltaMinutes),
            minutesToCivilTime(end + deltaMinutes),
          );
        }
        return;
      }
      if (selectedSlot) {
        const start = civilTimeToMinutes(selectedSlot.start) ?? 0;
        const end = civilTimeToMinutes(selectedSlot.end) ?? start + 60;
        if (resizeEdge === "start") {
          handleResizeSlot(
            selectedSlot.id,
            selectedSlot.date,
            minutesToCivilTime(start + deltaMinutes),
            minutesToCivilTime(end),
          );
        } else if (resizeEdge === "end") {
          handleResizeSlot(
            selectedSlot.id,
            selectedSlot.date,
            minutesToCivilTime(start),
            minutesToCivilTime(end + deltaMinutes),
          );
        } else {
          handleResizeSlot(
            selectedSlot.id,
            selectedSlot.date,
            minutesToCivilTime(start + deltaMinutes),
            minutesToCivilTime(end + deltaMinutes),
          );
        }
      }
    },
    [selectedBlock, selectedSlot, handleMoveBlock, handleResizeBlock, handleResizeSlot],
  );

  const deleteSelected = useCallback(() => {
    if (selectedBlock) {
      void runTbMutation("Delete time block", (operationId) =>
        deleteTimeBlock(selectedBlock.id, operationId),
      ).then((ok) => {
        if (ok) setSelectedKey(null);
      });
      return;
    }
    if (selectedSlot) {
      void runTbMutation("Delete time slot", (operationId) =>
        deleteTimeSlot(selectedSlot.id, operationId),
      ).then((ok) => {
        if (ok) setSelectedKey(null);
      });
    }
  }, [selectedBlock, selectedSlot, runTbMutation]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (editor || scheduleOpen || event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (
        target &&
        (target.closest('[role="dialog"],dialog') ||
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (
        target &&
        target !== document.body &&
        !target.closest('[data-testid="timeblocking-view"]')
      )
        return;
      if (event.key === "Enter" && target?.closest("button")) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
        if (
          event.key.toLowerCase() === "c" &&
          selectedBlock &&
          !window.getSelection()?.toString()
        ) {
          event.preventDefault();
          copy();
        } else if (event.key.toLowerCase() === "d" && selectedBlock) {
          event.preventDefault();
          duplicate();
        } else if (event.key.toLowerCase() === "v" && clipboard) {
          event.preventDefault();
          paste();
        }
        return;
      }
      // Plain keys act only on the schedule itself, a block or a slot header. A control inside a
      // slot (such as "Remove from slot") owns its own keys, and a stray key elsewhere (or
      // Backspace on a toolbar button) never changes or deletes anything.
      if (
        !target?.matches(
          '[data-testid="timeblocking-timeline"], [data-block-id], [data-slot-select]',
        )
      )
        return;
      if (!event.ctrlKey && !event.metaKey && !event.altKey && /^[1-7]$/.test(event.key)) {
        event.preventDefault();
        changeColumns(Number(event.key));
        return;
      }
      const step = gridInterval;
      if (event.key === "ArrowLeft" && !event.metaKey && !event.ctrlKey && !selectedKey) {
        event.preventDefault();
        navigate(-1);
      } else if (event.key === "ArrowRight" && !event.metaKey && !event.ctrlKey && !selectedKey) {
        event.preventDefault();
        navigate(1);
      } else if (event.key === "ArrowUp" && selectedKey) {
        event.preventDefault();
        nudgeSelected(-step, event.shiftKey ? "start" : null);
      } else if (event.key === "ArrowDown" && selectedKey) {
        event.preventDefault();
        nudgeSelected(step, event.shiftKey ? "end" : null);
      } else if ((event.key === "Delete" || event.key === "Backspace") && selectedKey) {
        event.preventDefault();
        deleteSelected();
      } else if (event.key === "Enter" && selectedKey) {
        event.preventDefault();
        if (selectedBlock) setEditor(blockToEditorValues(selectedBlock));
        if (selectedSlot) setEditor(slotToEditorValues(selectedSlot));
      } else if (event.key === "t" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        navigate(0);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    editor,
    scheduleOpen,
    navigate,
    changeColumns,
    copy,
    duplicate,
    paste,
    clipboard,
    selectedKey,
    selectedBlock,
    selectedSlot,
    gridInterval,
    nudgeSelected,
    deleteSelected,
  ]);

  const periodLabel = formatTimeblockingRangeLabel(selectedDate, columns);
  const isToday = toCivilDateKey(selectedDate) === todayKey();

  const openAddSlot = () => {
    const date = toCivilDateKey(selectedDate);
    setEditor(
      createDraftValues({
        kind: "slot",
        date,
        start: "13:00",
        end: "14:00",
        title: "Time slot",
      }),
    );
  };

  const openAddBlock = (taskId?: string) => {
    const task = taskId ? tasksById.get(taskId) : undefined;
    const date = toCivilDateKey(selectedDate);
    const duration = task?.estimated_minutes ?? defaultDuration;
    const start = workDayStart;
    const end = minutesToCivilTime(
      Math.min(civilTimeToMinutes(workDayEnd)!, civilTimeToMinutes(start)! + duration),
    );
    setEditor(
      createDraftValues({
        kind: "block",
        date,
        start,
        end,
        taskId,
        title: task?.title,
      }),
    );
  };

  return (
    <div
      className="-my-3 -mr-3 flex h-full min-h-0 flex-col md:-my-6 md:-mr-6"
      aria-busy={loading || mutationPending || undefined}
      data-testid="timeblocking-view"
    >
      <h1 id={VIEW_HEADING_ID} className="sr-only">
        Timeblocking
      </h1>
      {replanUnavailable && (
        <div
          className="border-b border-warning/30 bg-warning/10 px-4 py-2 text-sm text-on-surface"
          role="status"
          data-testid="replan-unavailable"
        >
          {replanUnavailable}
        </div>
      )}
      <ReplanBanner
        staleBlocks={replanPreview?.time_blocks ?? []}
        pending={mutationPending}
        error={mutationError}
        onReplan={handleReplan}
      />

      <div
        className={`flex min-h-[68px] shrink-0 flex-wrap items-center gap-1.5 border-b border-border bg-surface px-2 sm:gap-3 ${
          phase3VisualFixture ? "pt-[22px] pb-0 sm:pr-10 sm:pl-4" : "py-2 sm:px-4"
        }`}
      >
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded p-1 text-on-surface-secondary hover:bg-surface-secondary sm:min-h-0 sm:min-w-0"
          aria-label="Previous"
        >
          <ChevronLeft size={18} />
        </button>
        <button
          type="button"
          onClick={() => navigate(0)}
          className={`min-h-[44px] rounded-md px-3 py-1 text-sm font-medium sm:min-h-0 ${
            isToday
              ? "bg-surface-secondary text-on-surface"
              : "bg-surface-secondary text-on-surface hover:bg-surface-tertiary"
          }`}
        >
          Today
        </button>
        <button
          type="button"
          onClick={() => navigate(1)}
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded p-1 text-on-surface-secondary hover:bg-surface-secondary sm:min-h-0 sm:min-w-0"
          aria-label="Next"
        >
          <ChevronRight size={18} />
        </button>

        <span
          className="min-w-0 flex-1 truncate text-center text-xs text-on-surface-secondary sm:text-sm"
          data-testid="date-range-label"
        >
          {periodLabel}
        </span>

        <div
          role="group"
          className="flex items-center gap-0.5 bg-surface-secondary rounded-md p-0.5"
          data-testid="view-mode-selector"
          aria-label="Timeblocking view"
        >
          {(
            [
              ["Day", 1],
              ["3D", 3],
              ["5D", 5],
              ["Week", 7],
            ] as const
          ).map(([label, count]) => {
            const selected = count === columns;
            return (
              <button
                key={label}
                type="button"
                aria-pressed={selected}
                disabled={preferencesPending || !appSettings}
                onClick={() => changeColumns(count)}
                className={`min-h-[44px] sm:min-h-0 px-2 sm:px-2.5 py-1 text-xs font-medium rounded transition-colors ${
                  selected
                    ? "bg-accent-action text-on-accent-action"
                    : "text-on-surface-secondary hover:text-on-surface"
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={() => setScheduleOpen(true)}
          aria-label="Auto-schedule"
          className="min-h-[44px] sm:min-h-0 flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md bg-accent-action/10 text-accent-foreground hover:bg-accent-action/15 transition-colors"
          data-testid="auto-schedule-btn"
        >
          <CalendarClock size={14} aria-hidden="true" />
          <Sparkles size={10} aria-hidden="true" />
          <span className="hidden sm:inline">Auto-schedule</span>
        </button>
        <button
          type="button"
          onClick={() => openAddBlock()}
          aria-label="Add block"
          className="flex min-h-[44px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium hover:bg-surface-secondary sm:min-h-0"
          data-testid="add-block-btn"
        >
          <Plus size={14} aria-hidden="true" />
          <span className="hidden sm:inline">Add block</span>
        </button>
        <button
          type="button"
          onClick={openAddSlot}
          aria-label="Add slot"
          className="flex min-h-[44px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium hover:bg-surface-secondary sm:min-h-0"
          data-testid="add-slot-btn"
        >
          <ListPlus size={14} aria-hidden="true" />
          <span className="hidden sm:inline">Add slot</span>
        </button>

        <CurrentBlockFocus blocks={blocks} />
        {clipboard && (
          <button
            type="button"
            onClick={() => paste()}
            className="rounded px-2 py-1 text-xs hover:bg-surface-secondary"
          >
            Paste block
          </button>
        )}
        <SettingsPopover
          planning={appSettings?.planning}
          columns={columns}
          gridInterval={gridInterval}
          defaultDuration={defaultDuration}
          pending={preferencesPending}
          onSave={persist}
          capacityMinutes={settings?.capacity_minutes ?? null}
          workDayStart={workDayStart}
          workDayEnd={workDayEnd}
          timeZone={settings?.time_zone}
          weekStart={settings?.week_start}
        />
      </div>

      <div id={liveRegionId} role="status" aria-live="polite" className="sr-only">
        {liveMessage}
      </div>

      {(error || mutationError) && (
        <div
          role="alert"
          className="border-b border-error/30 bg-error/5 px-4 py-2 text-sm text-error"
          data-testid="timeblocking-error"
        >
          {mutationError ?? error}
          {error && (
            <button type="button" onClick={() => void load()} className="ml-2 underline">
              Retry
            </button>
          )}
        </div>
      )}

      {selectedKey && (selectedBlock || selectedSlot) && (
        <div
          className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-secondary px-4 py-2 text-xs text-on-surface-muted"
          data-testid="selection-keyboard-bar"
        >
          <span>
            Selected: {selectedBlock?.title ?? selectedSlot?.title}
            {(selectedBlock?.recurrence_rule ||
              selectedBlock?.recurrence_parent_id ||
              selectedSlot?.recurrence_rule ||
              selectedSlot?.recurrence_parent_id) && (
              <span className="ml-1 text-warning">(series)</span>
            )}
          </span>
          {selectedBlock && (
            <>
              <button
                type="button"
                onClick={copy}
                className="rounded border border-border px-2 py-1 hover:bg-surface"
              >
                Copy block
              </button>
              <button
                type="button"
                disabled={mutationPending}
                onClick={duplicate}
                className="rounded border border-border px-2 py-1 hover:bg-surface"
              >
                Duplicate block
              </button>
            </>
          )}
          {selectedSlot && (
            <button
              type="button"
              disabled={mutationPending || !selectedSlot.task_ids?.length}
              onClick={() =>
                void runTbMutation("Clear slot tasks", (id) =>
                  replaceTimeSlotTasks(selectedSlot.id, { task_ids: [] }, id),
                )
              }
              className="rounded border border-border px-2 py-1 hover:bg-surface"
            >
              Clear slot tasks
            </button>
          )}
          <button
            type="button"
            disabled={mutationPending}
            className="rounded border border-border px-2 py-1 text-on-surface hover:bg-surface disabled:opacity-50"
            onClick={() => nudgeSelected(-gridInterval)}
          >
            Move earlier
          </button>
          <button
            type="button"
            disabled={mutationPending}
            className="rounded border border-border px-2 py-1 text-on-surface hover:bg-surface disabled:opacity-50"
            onClick={() => nudgeSelected(gridInterval)}
          >
            Move later
          </button>
          <button
            type="button"
            disabled={mutationPending}
            className="rounded border border-border px-2 py-1 text-on-surface hover:bg-surface disabled:opacity-50"
            onClick={() => nudgeSelected(-gridInterval, "start")}
          >
            Start earlier
          </button>
          <button
            type="button"
            disabled={mutationPending}
            className="rounded border border-border px-2 py-1 text-on-surface hover:bg-surface disabled:opacity-50"
            onClick={() => nudgeSelected(gridInterval, "end")}
          >
            End later
          </button>
          <button
            type="button"
            disabled={mutationPending}
            className="rounded border border-border px-2 py-1 text-on-surface hover:bg-surface disabled:opacity-50"
            onClick={() => {
              if (selectedBlock) setEditor(blockToEditorValues(selectedBlock));
              if (selectedSlot) setEditor(slotToEditorValues(selectedSlot));
            }}
          >
            Edit
          </button>
          <button
            type="button"
            disabled={mutationPending}
            className="rounded border border-border px-2 py-1 text-error hover:bg-error/10 disabled:opacity-50"
            onClick={deleteSelected}
          >
            Delete
          </button>
          <button
            type="button"
            className="rounded border border-border px-2 py-1 text-on-surface hover:bg-surface"
            onClick={() => setSelectedKey(null)}
          >
            Clear selection
          </button>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {!sidebarCollapsed && (
          <div
            className="hidden w-[min(100%,280px)] shrink-0 flex-col md:flex"
            data-testid="timeblocking-sidebar-shell"
          >
            <div className="min-h-0 flex-1">
              <TaskSidebar
                tasks={taskQuery.tasks}
                scheduledTaskIds={scheduledTaskIds}
                onSelectTask={onSelectTask}
                onScheduleTask={openAddBlock}
              />
            </div>
            {(taskQuery.nextCursor || taskQuery.error) && (
              <div className="border-r border-border bg-surface-secondary px-3 pb-3">
                <TaskPagination query={taskQuery} showInitialError />
              </div>
            )}
          </div>
        )}
        {!sidebarCollapsed && (
          <div
            className="hidden w-1 shrink-0 bg-border md:block"
            data-testid="timeblocking-sidebar-divider"
          />
        )}
        <button
          type="button"
          onClick={() => setSidebarCollapsed((value) => !value)}
          className="hidden w-6 shrink-0 items-center justify-center bg-surface text-on-surface-muted transition-colors hover:bg-surface-hover md:flex"
          aria-label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
          data-testid="sidebar-toggle"
        >
          {sidebarCollapsed ? <PanelLeftOpen size={14} /> : <PanelLeftClose size={14} />}
        </button>

        {/* Skeleton only before the first load: swapping the grid out on later reloads
            would drop keyboard focus from the schedule. */}
        {loading && settings === null ? (
          <ViewSkeleton />
        ) : (
          <TimelineGrid
            mode={mode}
            rangeFrom={range.from}
            rangeTo={range.to}
            blocks={blocks}
            slots={slots}
            tasksById={tasksById}
            projectsById={projectsById}
            workDayStart={workDayStart}
            workDayEnd={workDayEnd}
            gridInterval={gridInterval}
            defaultDuration={defaultDuration}
            selectedKey={selectedKey}
            mutationPending={mutationPending}
            phase3VisualFixture={phase3VisualFixture}
            onSelect={setSelectedKey}
            onPaste={clipboard ? paste : undefined}
            onOpenBlockEditor={(key) => {
              const block = blocks.find((item) => item.occurrence_key === key);
              if (block) setEditor(blockToEditorValues(block));
            }}
            onOpenSlotEditor={(key) => {
              const slot = slots.find((item) => item.occurrence_key === key);
              if (slot) setEditor(slotToEditorValues(slot));
            }}
            onCreateBlock={handleCreateBlock}
            onMoveBlock={handleMoveBlock}
            onResizeBlock={handleResizeBlock}
            onResizeSlot={handleResizeSlot}
            onToggleTask={(taskId) => void handleToggleTask(taskId)}
            onRemoveSlotTask={handleRemoveSlotTask}
            onReorderSlotTask={handleReorderSlotTask}
            onAppendSlotTask={handleAppendSlotTask}
          />
        )}
      </div>

      {scheduleOpen && (
        <ScheduleReview
          date={toCivilDateKey(selectedDate)}
          onClose={() => setScheduleOpen(false)}
          onChanged={load}
        />
      )}
      <BlockEditorDialog
        open={editor !== null}
        initial={editor}
        tasks={taskQuery.tasks}
        taskPagination={<TaskPagination query={taskQuery} showInitialError />}
        projects={projects}
        slots={slots}
        pending={mutationPending}
        error={mutationError}
        onClose={() => setEditor(null)}
        onSave={handleSaveEditor}
        onDelete={handleDeleteEditor}
      />
    </div>
  );
}
