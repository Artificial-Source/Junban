/** Rules, thresholds and capacity belong to the owner; only dismissal is local. */
import { useCallback, useEffect, useRef, useState } from "react";
import { getNudges, type NudgeRuleKindDto, type NudgesResponse } from "../api/client";
import { useWorkspace } from "../context/WorkspaceContext";
import { RefreshCoalescer } from "./liveQuery";
import { nudgeMessage } from "../lib/planningLabels";

export type ActiveNudge = {
  id: string;
  kind: NudgeRuleKindDto;
  message: string;
  taskIds: string[];
};

export function useSmartNudges({ enabled = true }: { enabled?: boolean } = {}): {
  activeNudges: ActiveNudge[];
  dismiss: (id: string) => void;
} {
  const { revision, settings, showToast, dismissToast, toasts } = useWorkspace();
  const active =
    enabled &&
    settings?.features.nudges_enabled &&
    settings.planning.nudge_rules.some((rule) => rule.enabled);
  const [nudges, setNudges] = useState<ActiveNudge[]>([]);
  const dismissedRef = useRef(new Set<string>());
  const [reader] = useState(() => new RefreshCoalescer());
  const notification = useRef<{ kind: string; id: string; appeared: boolean } | null>(null);

  const applyRules = useCallback((rules: NudgesResponse["rules"]) => {
    const next: ActiveNudge[] = [];
    for (const rule of rules) {
      const id = rule.kind;
      if (dismissedRef.current.has(id)) continue;
      next.push({
        id,
        kind: rule.kind,
        message: nudgeMessage(rule.kind, rule.task_ids.length),
        taskIds: rule.task_ids,
      });
    }
    setNudges(next);
  }, []);

  useEffect(() => {
    if (!active) {
      setNudges((current) => (current.length ? [] : current));
      return;
    }
    const controller = new AbortController();
    const refresh = () => {
      void reader.run(async () => {
        if (controller.signal.aborted) return;
        try {
          const response = await getNudges(controller.signal);
          if (!controller.signal.aborted && response.revision >= revision)
            applyRules(response.rules);
        } catch {
          // A failed background read must not interrupt the shell. Try again next cycle.
        }
      });
    };
    const idle = typeof window.requestIdleCallback === "function";
    const handle = idle
      ? window.requestIdleCallback(refresh, { timeout: 600 })
      : window.setTimeout(refresh, 120);
    const interval = window.setInterval(() => {
      if (!reader.isInFlight) refresh();
    }, 5 * 60_000);
    return () => {
      controller.abort();
      if (idle) window.cancelIdleCallback(handle);
      else window.clearTimeout(handle);
      window.clearInterval(interval);
    };
  }, [active, revision, reader, applyRules]);

  const dismiss = useCallback((id: string) => {
    dismissedRef.current.add(id);
    setNudges((prev) => prev.filter((n) => n.id !== id));
  }, []);

  // Use the toast's actual lifetime, including keyboard focus and hover pauses.
  const first = active ? nudges[0] : undefined;
  const kind = first?.id;
  const message = first?.message;
  useEffect(() => {
    if (!kind || !message) return;
    const id = showToast("info", message, {
      inverted: true,
      durationMs: 8000,
      action: {
        label: "Dismiss",
        onClick: () => dismiss(kind),
      },
    });
    notification.current = { kind, id, appeared: false };
    return () => {
      notification.current = null;
      dismissToast(id);
    };
  }, [kind, message, showToast, dismissToast, dismiss]);

  useEffect(() => {
    const shown = notification.current;
    if (!shown) return;
    if (toasts.some((toast) => toast.id === shown.id)) shown.appeared = true;
    else if (shown.appeared) dismiss(shown.kind);
  }, [toasts, dismiss]);

  return { activeNudges: nudges, dismiss };
}
