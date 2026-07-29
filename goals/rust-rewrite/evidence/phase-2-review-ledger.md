# Phase 2 review ledger

Status values: `open`, `fixed`, `rejected`, or `deferred`. Phase 2 may not close with an open or silently deferred material finding.

| ID | Severity | Status | Finding | Resolution evidence |
|---|---|---|---|---|
| P2-FE-001 | critical | open | Any revision reload unmounts task detail and destroys unsaved draft edits. | Pending. |
| P2-FE-002 | high | open | Multi-select state is not wired into task lists, so bulk actions cannot appear. | Pending. |
| P2-FE-003 | high | open | View-task SSE handlers retain the first query and can resync stale parameters. | Pending. |
| P2-FE-004 | high | open | Quick entry parses tag/project names but drops them when creating a task. | Pending. |
| P2-FE-005 | high | open | Live and saved filters send tag names as UUIDs and omit parsed status/project clauses. | Pending. |
| P2-FE-006 | high | open | Bulk tag sends free-text names where the API requires tag IDs. | Pending. |
| P2-FE-007 | high | open | Templates can be applied but cannot be created, edited, or deleted in the UI. | Pending. |
| P2-FE-008 | medium | open | Hierarchy mutation, relation mutation, and keyboard board moves are incomplete. | Pending. |
| P2-FE-009 | medium | open | Own mutation responses and outcome-unknown paths do not authoritatively converge task queries. | Pending. |
