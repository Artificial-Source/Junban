import type { ResyncPage, ResyncPageOutcome } from "junban:plugin/types@0.1.0";

/** Acknowledge resync without replacing KV. Use only when no state is derived from snapshots. */
export function leaveKv(page: ResyncPage): ResyncPageOutcome {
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
}
