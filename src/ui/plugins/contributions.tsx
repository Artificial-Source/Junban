/**
 * Host-rendered contribution slots: views, panels, status, command helpers.
 */

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError } from "../api/client";
import { useFocusTrap } from "../hooks/useFocusTrap";
import { DeclarativeRenderer } from "./DeclarativeRenderer";
import {
  contributionKey,
  invocationProblem,
  partitionContributions,
  usePlugins,
} from "./PluginProvider";
import {
  commandScalarTags,
  type CommandInput,
  type CommandScalarKind,
  type CommandValue,
  type PluginContribution,
  type RenderedContribution,
  type ScalarNamedValue,
  type ScalarValue,
} from "./types";
import { VIEW_HEADING_ID } from "../lib/pageTitle";

export function pluginCommandPaletteEntries(
  contributions: PluginContribution[],
  select: (contribution: PluginContribution) => void,
): Array<{ id: string; name: string; callback: () => void }> {
  const { commands } = partitionContributions(contributions);
  return commands.map((contribution) => ({
    id: `plugin:${contribution.pluginId}:${contribution.localId}`,
    name: `${contribution.title} — ${contribution.pluginId}`,
    callback: () => select(contribution),
  }));
}

async function waitForPlugin(signal: AbortSignal, delay: number) {
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, delay);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

function SurfaceBody({ contribution }: { contribution: PluginContribution }) {
  const { renderSurface, invokeAction, surfaceVersions, watchSurface } = usePlugins();
  // The caller keys this body by its admitted identity. A rediscovery that
  // returns the same fence must not retry a failed request indefinitely.
  const [admitted] = useState(contribution);
  const [rendered, setRendered] = useState<RenderedContribution | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const globalVersion = surfaceVersions?.get(null) ?? 0;
  const pluginVersion = surfaceVersions?.get(contribution.pluginId) ?? 0;

  useEffect(() => watchSurface?.(), [watchSurface]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const load = async () => {
      for (const retryDelay of [150, 350, null]) {
        if (controller.signal.aborted) return;
        try {
          const result = await renderSurface(admitted, controller.signal);
          if (controller.signal.aborted) return;
          if (!result) throw new Error("This plugin surface is unavailable.");
          setRendered(result);
          setLoading(false);
          return;
        } catch (err) {
          if (controller.signal.aborted) return;
          // The host admits one hook per plugin. An independent panel may have
          // raced our read; retry only this explicit, pre-dispatch refusal.
          if (
            retryDelay !== null &&
            err instanceof ApiError &&
            err.status === 429 &&
            err.code === "plugin_busy"
          ) {
            await waitForPlugin(controller.signal, retryDelay);
            continue;
          }
          setRendered(null);
          setError(err instanceof Error ? err.message : "Could not load the plugin surface.");
          setLoading(false);
          return;
        }
      }
    };
    void load();
    return () => controller.abort();
  }, [admitted, renderSurface, attempt, globalVersion, pluginVersion]);

  async function runAction(actionId: string, values: ScalarNamedValue[]) {
    if (pending || loading) return;
    setPending(true);
    setActionError(null);
    try {
      await invokeAction(contribution, actionId, values);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not run the plugin action.");
    } finally {
      setPending(false);
    }
  }

  if (error) {
    return (
      <div className="space-y-1 text-xs">
        <p role="alert" className="text-error">
          {error}
        </p>
        <button type="button" className="underline" onClick={() => setAttempt((n) => n + 1)}>
          Retry {contribution.title}
        </button>
      </div>
    );
  }
  if (!rendered) {
    return (
      <p role="status" className="text-xs text-on-surface-muted">
        Loading {contribution.title}…
      </p>
    );
  }
  return (
    <>
      {actionError && (
        <p role="alert" className="text-xs text-error">
          {actionError}
        </p>
      )}
      <DeclarativeRenderer
        surface={rendered.surface}
        onAction={runAction}
        disabled={pending || loading}
      />
    </>
  );
}

export function PluginStatusBar({ className = "" }: { className?: string }) {
  const { statuses } = partitionContributions(usePlugins().contributions);
  if (statuses.length === 0) return null;
  return (
    <div
      data-testid="plugin-status-bar"
      className={`flex items-center gap-3 border-t border-border bg-surface-secondary/60 px-3 py-1.5 text-xs text-on-surface-secondary ${className}`}
    >
      {statuses.map((status) => (
        <SurfaceBody key={contributionKey(status)} contribution={status} />
      ))}
    </div>
  );
}

export type PluginSidebarPanelsProps = {
  /** Collapsed chrome hides panel bodies entirely (no partial icon-only state). */
  collapsed?: boolean;
};

export function PluginSidebarPanels({ collapsed = false }: PluginSidebarPanelsProps) {
  const { sidebarPanels } = partitionContributions(usePlugins().contributions);
  if (collapsed || sidebarPanels.length === 0) return null;
  return (
    <div data-testid="plugin-sidebar-panels" className="space-y-3 p-3">
      {sidebarPanels.map((panel) => (
        <PluginPanel key={contributionKey(panel)} title={panel.title} contribution={panel}>
          <SurfaceBody contribution={panel} />
        </PluginPanel>
      ))}
    </div>
  );
}

export function PluginPanel({
  title,
  contribution,
  rendered,
  onAction,
  children,
}: {
  title: string;
  contribution?: PluginContribution;
  rendered?: RenderedContribution | null;
  onAction?: (actionId: string, values: ScalarNamedValue[]) => void;
  children?: ReactNode;
}) {
  return (
    <section
      data-testid="plugin-panel"
      data-plugin-id={contribution?.pluginId}
      className="rounded-lg border border-border bg-surface"
    >
      <header className="border-b border-border px-3 py-2">
        <h3 className="text-sm font-semibold text-on-surface">{title}</h3>
      </header>
      <div className="p-3">
        {children}
        {rendered ? (
          <DeclarativeRenderer surface={rendered.surface} onAction={onAction} />
        ) : !children ? (
          <p className="text-xs text-on-surface-muted">Loading…</p>
        ) : null}
      </div>
    </section>
  );
}

export function PluginViewHost({ contribution }: { contribution: PluginContribution }) {
  return (
    <div data-testid="plugin-view-host" className="flex h-full min-h-0 flex-col">
      <header className="border-b border-border px-6 py-4">
        <h1 id={VIEW_HEADING_ID} className="text-lg font-semibold text-on-surface">
          {contribution.title}
        </h1>
        <p className="text-xs text-on-surface-muted">Plugin view · {contribution.pluginId}</p>
      </header>
      <div className="flex flex-1 items-center justify-center overflow-auto p-8">
        <SurfaceBody key={contributionKey(contribution)} contribution={contribution} />
      </div>
    </div>
  );
}

const COMMAND_LIST_MAX = 500;
const COMMAND_VALUE_BYTES = 2_048;
const COMMAND_REQUEST_BYTES = 32_768;
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const encoder = new TextEncoder();

function commandScalar(kind: CommandScalarKind, value: string): ScalarValue {
  if (encoder.encode(value).length > COMMAND_VALUE_BYTES) throw new Error("Value is too long.");
  switch (kind) {
    case "integer": {
      const number = Number(value);
      if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(number))
        throw new Error("Enter a whole number.");
      return { tag: "integer-value", val: number };
    }
    case "boolean":
      if (value !== "true" && value !== "false") throw new Error("Enter true or false.");
      return { tag: "boolean-value", val: value === "true" };
    case "date": {
      const date = new Date(`${value}T00:00:00Z`);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(date.getTime()) ||
        date.toISOString().slice(0, 10) !== value
      )
        throw new Error("Enter a date as YYYY-MM-DD.");
      return { tag: "date-value", val: value };
    }
    case "timestamp":
      if (
        !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
        Number.isNaN(Date.parse(value))
      )
        throw new Error("Enter a timestamp with a UTC offset (or Z).");
      return { tag: "timestamp-value", val: value };
    case "task-id":
    case "project-id":
    case "tag-id":
      if (!ID_PATTERN.test(value)) throw new Error("Enter a valid ID.");
      return { tag: kind, val: value };
    default:
      return { tag: commandScalarTags[kind], val: value };
  }
}

function commandValues(inputs: CommandInput[], form: FormData): CommandValue[] {
  const values: CommandValue[] = [];
  for (const input of inputs) {
    const value = String(form.get(input.id) ?? "").trim();
    try {
      if (!value) {
        if (input.required) throw new Error("This field is required.");
        continue;
      }
      const kind = input.kind;
      if (kind.endsWith("-list")) {
        const scalarKind = kind.slice(0, -5) as CommandScalarKind;
        const items = value
          .split(scalarKind === "string" ? /\r?\n/ : /[\s,]+/)
          .map((item) => item.trim())
          .filter(Boolean);
        if (!items.length || items.length > COMMAND_LIST_MAX)
          throw new Error("Enter 1 to 500 items.");
        if (scalarKind.endsWith("-id") && new Set(items).size !== items.length)
          throw new Error("Enter unique IDs.");
        values.push({
          name: input.id,
          value: {
            tag: kind as `${CommandScalarKind}-list`,
            val: items.map((item) => commandScalar(scalarKind, item).val),
          },
        });
      } else {
        values.push({
          name: input.id,
          value: {
            tag: "scalar",
            val: commandScalar(kind as CommandScalarKind, value),
          },
        });
      }
    } catch (err) {
      throw new Error(`${input.label}: ${err instanceof Error ? err.message : "Invalid value."}`);
    }
  }
  if (encoder.encode(JSON.stringify(values)).length > COMMAND_REQUEST_BYTES)
    throw new Error("Use fewer or shorter values.");
  return values;
}

export function PluginCommandDialog({
  contribution,
  onClose,
  returnFocusTo,
}: {
  contribution: PluginContribution;
  onClose: () => void;
  returnFocusTo?: HTMLElement | null;
}) {
  const { contributions, invokeCommand } = usePlugins();
  const dialogRef = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const inputs = contribution.inputs ?? [];
  const available = contributions.some(
    (entry) => entry.kind === "command" && contributionKey(entry) === contributionKey(contribution),
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [completed, setCompleted] = useState(false);
  useFocusTrap(dialogRef, true, returnFocusTo);

  async function run(values: CommandValue[]) {
    if (!available || pending || completed) return;
    setError(null);
    setPending(true);
    try {
      const problem = invocationProblem(await invokeCommand(contribution, values));
      if (problem) setError(problem);
      else setCompleted(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run the plugin command.");
    } finally {
      setPending(false);
    }
  }

  useEffect(() => {
    if (inputs.length !== 0 || started.current || !available) return;
    started.current = true;
    void run([]);
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      void run(commandValues(inputs, new FormData(event.currentTarget)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check the command inputs.");
    }
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4">
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={contribution.title}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.stopPropagation();
          if (!pending) onClose();
        }}
        className="max-h-[85dvh] w-full max-w-md overflow-auto rounded-xl border border-border bg-surface p-5 text-on-surface shadow-2xl"
      >
        <h2 className="text-lg font-semibold">{contribution.title}</h2>
        {contribution.description && (
          <p className="mt-1 text-sm text-on-surface-secondary">{contribution.description}</p>
        )}
        <form className="mt-4 space-y-4" onSubmit={submit}>
          {available &&
            !completed &&
            inputs.map((input) => (
              <label key={input.id} className="block space-y-1 text-sm">
                <span className="block font-medium">
                  {input.label}
                  {input.required ? " (required)" : ""}
                </span>
                {input.description && (
                  <span className="block text-xs text-on-surface-secondary">
                    {input.description}
                  </span>
                )}
                {input.kind.endsWith("-list") ? (
                  <textarea
                    name={input.id}
                    required={input.required}
                    disabled={pending}
                    maxLength={COMMAND_REQUEST_BYTES}
                    rows={3}
                    placeholder="One value per line"
                    className="w-full rounded border border-border bg-surface px-2 py-1.5"
                  />
                ) : input.kind === "boolean" ? (
                  <select
                    name={input.id}
                    required={input.required}
                    disabled={pending}
                    className="w-full rounded border border-border bg-surface px-2 py-1.5"
                  >
                    <option value="">Choose a value</option>
                    <option value="true">True</option>
                    <option value="false">False</option>
                  </select>
                ) : (
                  <input
                    name={input.id}
                    required={input.required}
                    disabled={pending}
                    type={input.kind === "date" ? "date" : "text"}
                    maxLength={COMMAND_VALUE_BYTES}
                    className="w-full rounded border border-border bg-surface px-2 py-1.5"
                  />
                )}
              </label>
            ))}
          {pending && (
            <p role="status" className="text-sm">
              Running command…
            </p>
          )}
          {completed && (
            <p role="status" className="text-sm">
              Command completed.
            </p>
          )}
          {!available && !completed && (
            <p role="alert" className="text-sm text-error">
              This command is no longer available. Reopen it from the command palette.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-error">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-3">
            <button
              type="button"
              disabled={pending}
              onClick={onClose}
              className="rounded px-3 py-1.5 text-sm"
            >
              {pending || completed || !available ? "Close" : "Cancel"}
            </button>
            {available && !completed && (!pending || inputs.length > 0) && (
              <button
                type="submit"
                disabled={pending}
                className="rounded bg-accent-action px-3 py-1.5 text-sm text-on-accent"
              >
                {error ? "Retry command" : "Run command"}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

/** Navigation entries for sidebar tools/nav slots (namespaced ids). */
export function pluginNavItems(contributions: PluginContribution[]) {
  const { navViews } = partitionContributions(contributions);
  return navViews.map((c) => ({
    id: `plugin-view:${c.pluginId}:${c.localId}`,
    pluginId: c.pluginId,
    surfaceId: c.localId,
    label: c.title,
    location: c.location ?? "tools",
    contribution: c,
  }));
}
