# Phase 2 review ledger

Status values: `open`, `fixed`, `rejected`, or `deferred`. Phase 2 may not close with an open or silently deferred material finding.

| ID | Severity | Status | Finding | Resolution evidence |
|---|---|---|---|---|
| P2-FE-001 | critical | fixed | Any revision reload unmounts task detail and destroys unsaved draft edits. | Detail stays mounted across non-affecting revisions; draft resets only on task-id change or successful Save; dirty same-task remote updates show stale notice + Reload. Files: `src/ui/app/AppLayout.tsx`, `src/ui/app/detailRefresh.ts`, `src/ui/components/TaskDetailPanel.tsx`. Tests: `src/ui/app/detailRefresh.test.ts`, `src/ui/components/TaskDetailPanel.test.tsx` (unsaved draft survival + stale/reload). |
| P2-FE-002 | high | fixed | Multi-select state is not wired into task lists, so bulk actions cannot appear. | AppLayout multi-select is passed through every TaskList/TaskItem list-style view; TaskList supplies visible ordered IDs for shift-range; route change still clears selection. Files: `src/ui/app/AppLayout.tsx`, `src/ui/components/TaskList.tsx`, `src/ui/views/{Inbox,Today,Upcoming,Project,FilterView,FiltersLabels}.tsx`, `src/ui/views/today/TodayTaskList.tsx`. Tests: `src/ui/components/TaskList.multiselect.test.tsx`, `src/ui/hooks/useMultiSelect.test.ts` (range). |
| P2-FE-003 | high | fixed | View-task SSE handlers retain the first query and can resync stale parameters. | `useViewTasks` event/resync callbacks go through stable refs to the current `useTaskQuery` instance. File: `src/ui/hooks/useViewTasks.ts`. Test: `src/ui/hooks/useViewTasks.test.ts` (Project A→B resync). |
| P2-FE-004 | high | open | Quick entry parses tag/project names but drops them when creating a task. | Pending. |
| P2-FE-005 | high | open | Live and saved filters send tag names as UUIDs and omit parsed status/project clauses. | Pending. |
| P2-FE-006 | high | open | Bulk tag sends free-text names where the API requires tag IDs. | Pending. |
| P2-FE-007 | high | open | Templates can be applied but cannot be created, edited, or deleted in the UI. | Pending. |
| P2-FE-008 | medium | open | Hierarchy mutation, relation mutation, and keyboard board moves are incomplete. | Pending. |
| P2-FE-009 | medium | fixed | Own mutation responses and outcome-unknown paths do not authoritatively converge task queries. | `runMutation`/`undo` fan committed events through task handlers then catalog; outcome-unknown triggers one coalesced task+catalog resync and keeps phase ambiguous. File: `src/ui/context/WorkspaceContext.tsx`. Test: `src/ui/context/WorkspaceContext.mutation.test.tsx`. |
