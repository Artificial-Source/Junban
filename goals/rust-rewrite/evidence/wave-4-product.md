# Product and authoring evidence

## Scope and authority

The work started from desktop source `4d89294` and imported the author kit at `305a300`. The [context map](wave-4-context-map.md) records the seven file leases, platform boundaries and test ownership. The owner approved visible product changes and their matching visual baselines in the 2026-11-25 overnight product directive (lines 17–22), recorded in the [ExecPlan](../execplan.md). That approval is not a waiver of comparison: existing historical captures are evidence, not output directories for a new application build. Native title-bar controls, main-document focus and native release gates belong to the desktop work.

## User-facing contracts

- **Capture and confirmation:** preview offsets address the exact untrimmed input in UTF-16; plain parser callers receive neither offsets nor a sampled date unless requested. The preview's relative dates and `as_of_date` use the same owner clock sample. A confirmed mutation, not a network write or a list refresh, authorizes Undo. A UI-controlled replay sends its original body, operation ID and event epoch; admission checks the epoch inside the owner's restore barrier. A changed profile must not consume the old idempotency key or create the task there. Notifications can link to the canonical destination; native and hosted paths differ, the destination does not.
- **Backups:** downloading a backup, checking the selected file and authorizing a replacement are different operations. The operator-only check stages and validates the real restore candidate, discards it and returns 204; it never applies it. No new data-scoped or MCP restore power. A lost restore response is not replayed. The server names a successful rollback only after restoring the original data; an ambiguous transport error or a rollback failure does not get that assurance.
- **Planning:** recurrence preview reads a pending task at an exact revision, uses its actual saved rule semantics and returns up to three dates without creating a successor. Sidebar and bottom-bar Add use the mounted, editable inline field or Quick Add; no second floating Add target. Snoozing changes the reminder rather than its task's due date.
- **Automation:** kept existing public operation names and authority. Exact `due_on` is distinct from the Today resource, which includes overdue pending tasks. A multi-page overdue reschedule must collect the target IDs before changing page membership. No new alias for recurrence, bulk scheduling, or first reminders. A rejected date reveals the field and rule but never the rejected text. A known stale import fingerprint tells the caller to preview again; unrelated conflicts do not guess that the file changed.

## Why the plugin history interface returns daily counts

A signed guest's existing `tasks:read` query uses the nominal `task-query`, `task-view`, and `task-page` records in [`plugin.wit`](../../../crates/junban-plugin-sdk/wit/plugin.wit). `task-view` is also in guest event/resync signatures. It has `updated-at` but no completion instant. Adding an optional field here would change the component ABI for existing consumers, not behave like adding an optional JSON property. A parallel versioned task-query, view and cursor family is not needed to answer this question. Direct `events:subscribe` is an independent grant: a subscribed guest may see its then-current event snapshot but is not automatically entitled to later edits or pre-install task text. A cascade can lack individual event subjects. Neither a synthetic event stream nor a new plaintext record feed is appropriate.

The chosen fallback is **one optional `host-completions.count-completed` import under the existing `tasks:read` grant**. It neither changes the frozen public task record nor requires subscriptions, storage, clock, or write access. The host returns an exact total, `from`, `before`, sampled owner date, and one count per local civil day from `from`, including zeroes. Empty explicit windows or windows over 31 days fail. No window means the owner’s current week beginning on the saved first weekday. There are no IDs, titles or descriptions in the result. The retained-completed-row bound of 20,000 fails explicitly rather than returning a partial total; the guest cannot label an error as zero.

The source is each retained task’s effective completion instant, not the latest edit or the observer’s activation time. Direct, bulk and cascade completions count their completed tasks individually. Tasks completed before install count; later edits do not move them. Undo, reopening, cancellation and deletion exclude the task. Redo or completion again counts it once at its effective time. A recurring task’s pending successor does not count. This is **not** an immutable history of every completion transition, a per-project analytics API, or a reconstruction of deleted records.

## Deferred-item accounting

| Earlier item | Product decision                                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| W2-056       | Bounded retained completion total and daily buckets, with the limits above. Not event-log completeness.                                         |
| W2-057       | First-run capture, useful empty states, navigation and instruction copy belong to the everyday shell and planning packages.                     |
| W2-058       | Clarify catalog/schema/help and test real scope-limited requests, not a parallel CLI or a broader MCP principal.                                |
| W2-059       | Compare matched source builds, workload and units; server cgroup memory, browser asset transfer and MCP process RSS are different measurements. |
| W2-060       | Native packaging, title bar, lifecycle, access boundary and whole-process-tree measurements stay with the desktop branch.                       |

Earlier screen or storage regressions are not counted as new product features; upstream evidence remains authoritative for them. No new account, sync service, always-on assistant, profile telemetry or permission channel was added.
