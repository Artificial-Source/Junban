import { getKv } from "junban:plugin/host-storage@0.1.0";
import type * as Guest from "junban:plugin/guest@0.1.0";
import type * as T from "junban:plugin/types@0.1.0";

const SURFACE = "check-in";
const KEY = "saved-check-in";

function notFound(field: string, message: string): T.PluginError {
  return { code: "not-found", field, message };
}

export const guest = {
  activate(_context: T.InvocationContext): void {},

  deactivate(_context: T.InvocationContext): void {},

  invokeCommand(_context: T.InvocationContext, call: T.CommandCall): T.PluginOutcome {
    if (call.commandId !== "save-check-in") {
      throw notFound("command-id", "Unknown command.");
    }
    return {
      effect: {
        tag: "kv-patch",
        val: { operations: [{ tag: "set", val: { key: KEY, value: Uint8Array.of(1) } }] },
      },
    };
  },

  handleEvent(_context: T.InvocationContext, _event: T.EventEnvelope): T.PluginOutcome {
    return {};
  },

  renderSurface(_context: T.InvocationContext, request: T.SurfaceRequest): T.Surface {
    if (request.surfaceId !== SURFACE) {
      throw notFound("surface-id", "Unknown surface.");
    }
    const saved = getKv([KEY]).some(({ key, value }) => key === KEY && value[0] === 1);
    return {
      surfaceId: SURFACE,
      rootIndex: 0,
      nodes: [
        { id: "root", content: { tag: "stack", val: { gap: 2, align: "stretch" } } },
        {
          id: "status",
          parentIndex: 0,
          content: {
            tag: "text",
            val: {
              text: saved ? "Check-in saved." : "No check-in yet.",
              tone: "neutral",
              size: "medium",
            },
          },
        },
      ],
    };
  },

  handleSurfaceAction(_context: T.InvocationContext, _action: T.SurfaceAction): T.PluginOutcome {
    throw notFound("action-id", "This plugin declares no actions.");
  },

  validateSettings(_context: T.InvocationContext, _values: T.SettingValues): T.ValidationIssue[] {
    return [];
  },

  resync(_context: T.InvocationContext, page: T.ResyncPage): T.ResyncPageOutcome {
    // Nothing is derived from the snapshot. Preserve the saved check-in flag.
    switch (page.tag) {
      case "snapshot":
        return {
          tag: "snapshot-ack",
          val: { sessionId: page.val.sessionId, pageIndex: page.val.pageIndex, kind: page.val.kind },
        };
      case "flush-staged-kv":
        return {
          tag: "flush-ack",
          val: {
            sessionId: page.val.sessionId,
            requestIndex: page.val.requestIndex,
            state: "complete",
          },
        };
      case "finalize":
        return { tag: "finalized", val: { sessionId: page.val.sessionId, choice: "leave-kv" } };
    }
  },

  callService(_context: T.InvocationContext, _call: T.ServiceCall): T.ServiceData {
    throw notFound("service-id", "This plugin declares no services.");
  },
} satisfies typeof Guest;
