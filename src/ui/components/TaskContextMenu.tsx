import { useLayoutEffect, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  duplicateTask,
  listTasks,
  dismissReminder,
  rescheduleReminder,
  type PatchTaskRequest,
} from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";
import { useFormDraft } from "../context/FormDrafts";
import { useTaskMutations } from "../hooks/useTaskMutations";
import { formatMutationError, UNCONFIRMED_SAVE } from "../hooks/useMutations";
import { GUIDANCE_DURATION_MS } from "./Toast";
import { appHref } from "../lib/routeLocation";
import { localDateTimeInputFromInstant } from "./taskDraft";
import { completionOrigin, playCompletionBurst } from "./CompletionBurst";

import type { TaskMenuTarget } from "../hooks/useTaskMenu";

type Page =
  | "Actions"
  | "Due date"
  | "Priority"
  | "Reminder"
  | "Labels"
  | "Move to project"
  | "Choose date"
  | "Choose reminder"
  | "Copy link"
  | "Delete task";
interface Action {
  label: string;
  run?: () => unknown;
  page?: Page;
  checked?: boolean;
}

export function TaskContextMenu({
  target,
  onClose,
  onEdit,
  onProject,
}: {
  target: TaskMenuTarget;
  onClose: () => void;
  onEdit: (id: string, opener: HTMLElement, initialFocus?: "subtask") => void;
  onProject: (id: string) => void;
}) {
  const { task, opener } = target;
  const {
    catalog,
    settings,
    runMutation,
    submitMutation,
    retryMutation,
    forgetMutation,
    getMutationScope,
    showToast,
  } = useWorkspace();
  const {
    patchTask,
    completeTask,
    uncompleteTask,
    cancelTask,
    reopenTask,
    moveTask,
    bulkTasks,
    deleteTask,
  } = useTaskMutations();
  const [page, setPage] = useState<Page>("Actions");
  const [busy, setBusy] = useState(false);
  const [date, setDate] = useState("");
  const [copyOperation, setCopyOperation] = useFormDraft<string | null>(
    `task:${task.id}:duplicate`,
    null,
  );
  const panel = useRef<HTMLDialogElement>(null);
  const backTo = useRef<string | null>(null);
  const link = new URL(appHref(`/tasks/${encodeURIComponent(task.id)}`), window.location.origin)
    .href;
  useLayoutEffect(() => {
    const dialog = panel.current!;
    dialog.showModal();
    return () => {
      dialog.close();
    };
  }, []);
  useLayoutEffect(() => {
    const dialog = panel.current!;
    const place = () => {
      const { width, height } = dialog.getBoundingClientRect();
      const left = target.align === "end" ? target.x - width : target.x;
      dialog.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
      dialog.style.top = `${Math.max(8, Math.min(target.y, window.innerHeight - height - 8))}px`;
    };
    place();
    window.addEventListener("resize", place);
    const items = [...dialog.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)')];
    (
      items.find((item) => item.textContent === backTo.current) ??
      dialog.querySelector<HTMLElement>("input") ??
      items[0] ??
      dialog.querySelector<HTMLElement>("button")
    )?.focus();
    return () => window.removeEventListener("resize", place);
  }, [target, page]);

  function close() {
    panel.current?.close();
    opener.focus({ preventScroll: true });
    onClose();
  }
  function back() {
    if (page === "Actions") close();
    else setPage("Actions");
  }
  function patch(body: PatchTaskRequest) {
    return patchTask(task.id, { ...body, expected_revision: task.revision });
  }
  function schedule(instant: string | null) {
    return runMutation(
      (id, epoch) =>
        instant
          ? rescheduleReminder(task.id, { remind_at: instant }, id, epoch)
          : dismissReminder(task.id, id, epoch),
      {
        undoLabel: instant ? "Set reminder" : "Clear reminder",
        successToast: instant ? "Reminder scheduled" : "Reminder cleared",
      },
    );
  }
  function dayOffset(offset: number | "Monday" | "Saturday", weekday: number) {
    return typeof offset === "number"
      ? offset
      : ((offset === "Monday" ? 1 : 6) - weekday + 7) % 7 || 7;
  }
  async function setRelativeDueDate(offset: number | "Monday" | "Saturday") {
    const scope = getMutationScope();
    if (!scope) {
      showToast("error", "Wait for the workspace to connect, then choose a due date.", {
        durationMs: GUIDANCE_DURATION_MS,
      });
      return false;
    }
    const { as_of_date } = await listTasks({ limit: 1 });
    if (!panel.current?.open || getMutationScope() !== scope) return;
    // UTC arithmetic on a date-only value cannot slip a day in the browser's zone.
    const date = new Date(`${as_of_date}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + dayOffset(offset, date.getUTCDay()));
    return patch({ due_date: date.toISOString().slice(0, 10), due_time: null });
  }
  function day(offset: number | "Monday" | "Saturday") {
    const date = new Date();
    date.setDate(date.getDate() + dayOffset(offset, date.getDay()));
    date.setHours(9, 0, 0, 0);
    return date;
  }
  async function duplicate() {
    const scope = getMutationScope();
    if (!scope) {
      showToast("error", "Wait for the workspace to connect, then duplicate the task.", {
        durationMs: GUIDANCE_DURATION_MS,
      });
      return;
    }
    const body = { expected_revision: task.revision };
    const result = copyOperation
      ? await retryMutation(copyOperation)
      : await submitMutation((id, epoch) => duplicateTask(task.id, body, id, epoch), {
          scope,
          replay: true,
          undoLabel: "Duplicate task",
          successToast: "Task duplicated",
          onOutcomeUnknown: setCopyOperation,
          onExpired: () => {
            setCopyOperation(null);
            showToast("info", "Check your list before duplicating this task again.");
          },
          onConfirmed: (receipt) => {
            setCopyOperation(null);
            forgetMutation(receipt.event.operation_id);
          },
        });
    if (result.status === "rejected") showToast("error", formatMutationError(result.error));
    if (result.status === "outcome-unknown") showToast("error", UNCONFIRMED_SAVE);
  }
  const edit = (initialFocus?: "subtask") => {
    close();
    onEdit(task.id, opener, initialFocus);
  };
  let items: Action[] = [];
  switch (page) {
    case "Actions":
      items = [
        { label: "Edit", run: edit },
        ...(task.status === "cancelled"
          ? []
          : [
              {
                label: task.status === "completed" ? "Mark incomplete" : "Complete",
                run: async () => {
                  if (task.status === "completed") return uncompleteTask(task.id);
                  const origin = completionOrigin(opener);
                  if (await completeTask(task.id)) playCompletionBurst(origin);
                },
              },
            ]),
        { label: "Due date", page: "Due date" },
        { label: "Priority", page: "Priority" },
        { label: "Reminder", page: "Reminder" },
        { label: "Labels", page: "Labels" },
        { label: "Add subtask", run: () => edit("subtask") },
        { label: "Move to project", page: "Move to project" },
        ...(target.move
          ? [
              { label: "Move up", run: () => target.move!("up") },
              { label: "Move down", run: () => target.move!("down") },
            ]
          : []),
        ...(task.project_id
          ? [{ label: "Go to project", run: () => onProject(task.project_id!) }]
          : []),
        {
          label: task.someday ? "Remove from Someday" : "Move to Someday",
          run: () => patch({ someday: !task.someday }),
        },
        {
          label: task.status === "cancelled" ? "Reopen" : "Mark as cancelled",
          run: () => (task.status === "cancelled" ? reopenTask(task.id) : cancelTask(task.id)),
        },
        { label: copyOperation ? "Check duplicate" : "Duplicate", run: duplicate },
        {
          label: "Copy link",
          run: async () => {
            try {
              await navigator.clipboard.writeText(link);
              showToast("success", "Task link copied");
            } catch {
              setPage("Copy link");
              return false;
            }
          },
        },
        settings?.task_defaults.confirm_before_delete !== false
          ? { label: "Delete", page: "Delete task" }
          : { label: "Delete", run: () => deleteTask(task.id) },
      ];
      break;
    case "Due date":
      items = [
        ...(
          [
            ["Today", 0],
            ["Tomorrow", 1],
            ["Next week", "Monday"],
            ["Next weekend", "Saturday"],
          ] as const
        ).map(([label, offset]) => ({
          label,
          run: () => setRelativeDueDate(offset),
        })),
        { label: "Choose date", page: "Choose date" },
        ...(task.due_date
          ? [{ label: "No date", run: () => patch({ due_date: null, due_time: null }) }]
          : []),
      ];
      break;
    case "Priority":
      items = [
        ...[1, 2, 3, 4].map((value) => ({
          label: `Priority ${value}`,
          checked: task.priority === value,
          run: () => patch({ priority: value }),
        })),
        { label: "No priority", checked: !task.priority, run: () => patch({ priority: null }) },
      ];
      break;
    case "Reminder":
      items = [
        ...(
          [
            ["In 30 minutes", 30],
            ["In 1 hour", 60],
            ["In 3 hours", 180],
          ] as const
        ).map(([label, minutes]) => ({
          label,
          run: () => schedule(new Date(Date.now() + minutes * 60_000).toISOString()),
        })),
        { label: "Tomorrow at 9 AM", run: () => schedule(day(1).toISOString()) },
        { label: "Next Monday at 9 AM", run: () => schedule(day("Monday").toISOString()) },
        { label: "Choose reminder", page: "Choose reminder" },
        ...(task.remind_at ? [{ label: "No reminder", run: () => schedule(null) }] : []),
      ];
      break;
    case "Labels":
      items = (catalog?.tags ?? []).map((tag) => {
        const selected = task.tag_ids.includes(tag.id);
        return {
          label: tag.name,
          checked: selected,
          run: () =>
            bulkTasks({
              task_ids: [task.id],
              action: { type: "tag", change: selected ? { remove: [tag.id] } : { add: [tag.id] } },
            }),
        };
      });
      break;
    case "Move to project":
      items = [
        { id: null, name: "Inbox" },
        ...(catalog?.projects ?? []).filter((p) => !p.archived),
      ].map((project) => ({
        label: project.name,
        checked: (task.project_id ?? null) === project.id,
        run: () => moveTask(task.id, { project_id: project.id, section_id: null, parent_id: null }),
      }));
      break;
  }
  async function choose(item: Action) {
    if (busy) return;
    if (item.page) {
      backTo.current = page === "Actions" ? item.label : backTo.current;
      setDate(
        item.page === "Choose date"
          ? (task.due_date ?? "")
          : localDateTimeInputFromInstant(task.remind_at),
      );
      setPage(item.page);
      return;
    }
    setBusy(true);
    try {
      if ((await item.run?.()) !== false && panel.current?.open) close();
    } catch {
      showToast("error", "The action could not be completed.");
    } finally {
      setBusy(false);
    }
  }
  const field = page === "Choose date" || page === "Choose reminder";
  const menu = !field && page !== "Copy link" && page !== "Delete task";
  const button =
    "w-full rounded px-3 py-1.5 text-left text-sm hover:bg-surface-secondary focus-visible:bg-surface-secondary focus-visible:outline-2 focus-visible:outline-focus disabled:opacity-50";
  return (
    <dialog
      ref={panel}
      aria-label={`Actions for ${task.title}`}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) back();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close();
      }}
      className="fixed inset-auto m-0 max-h-[calc(100dvh-1rem)] w-60 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-surface p-0 text-on-surface shadow-lg backdrop:bg-transparent"
    >
      <div className="p-1.5">
        {page !== "Actions" && (
          <button
            type="button"
            className={button + " text-on-surface-muted"}
            disabled={busy}
            onClick={back}
          >
            Back to actions
          </button>
        )}
        <div
          className="truncate px-3 py-1.5 text-xs font-medium text-on-surface-muted"
          title={task.title}
        >
          {page === "Actions" ? task.title : page}
        </div>
        {menu && (
          <div
            role="menu"
            aria-label={page === "Actions" ? `Task actions: ${task.title}` : page}
            aria-busy={busy || undefined}
            onKeyDown={(e) => {
              const buttons = [
                ...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
              ];
              const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
              if (e.key === "ArrowLeft" && page !== "Actions") {
                e.preventDefault();
                back();
              } else if (e.key === "ArrowRight" && items[i]?.page) {
                e.preventDefault();
                void choose(items[i]);
              } else if (
                buttons.length &&
                ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
              ) {
                e.preventDefault();
                buttons[
                  e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? buttons.length - 1
                      : (i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length
                ].focus();
              }
            }}
          >
            {items.map((item, i) => (
              <button
                key={i}
                type="button"
                role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={item.checked}
                aria-haspopup={
                  item.page &&
                  !["Delete task", "Choose date", "Choose reminder"].includes(item.page)
                    ? "menu"
                    : undefined
                }
                disabled={busy}
                onClick={() => void choose(item)}
                className={button + " flex items-center justify-between gap-2"}
              >
                <span className="truncate">{item.label}</span>
                {item.page && <ChevronRight size={14} aria-hidden="true" />}
                {item.checked && (
                  <span className="text-xs text-on-surface-muted" aria-hidden="true">
                    Set
                  </span>
                )}
              </button>
            ))}
            {!items.length && (
              <p className="px-3 py-2 text-sm text-on-surface-muted">
                {catalog ? "No labels yet." : "Labels are unavailable."}
              </p>
            )}
          </div>
        )}
        {field && (
          <form
            className="space-y-2 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              void choose({
                label: "Save",
                run: () =>
                  page === "Choose date"
                    ? patch({ due_date: date, due_time: null })
                    : schedule(new Date(date).toISOString()),
              });
            }}
          >
            <label className="block text-sm">
              {page === "Choose date" ? "Due date" : "Reminder time"}
              <input
                required
                className="mt-1 w-full rounded border border-border bg-surface px-2 py-1.5"
                type={page === "Choose date" ? "date" : "datetime-local"}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <button disabled={busy || !date} className={button}>
              Save
            </button>
          </form>
        )}
        {page === "Copy link" && (
          <label className="block p-2 text-sm">
            Copy this task link
            <input
              readOnly
              value={link}
              onFocus={(e) => e.target.select()}
              className="mt-2 w-full rounded border border-border bg-surface p-2"
            />
          </label>
        )}
        {page === "Delete task" && (
          <>
            <p className="px-3 py-2 text-sm">Delete {task.title}?</p>
            <button
              type="button"
              className={button + " text-error"}
              disabled={busy}
              onClick={() => void choose({ label: "Delete", run: () => deleteTask(task.id) })}
            >
              Delete task
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}
