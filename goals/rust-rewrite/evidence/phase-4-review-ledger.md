# Phase 4 review ledger

Date opened: 2026-08-02
Review base: `b68afbc..4952ad6`
Reviewer: database specialist completion gate; security specialist follow-up

Phase 4 remains **open**. Every fixed finding requires a focused regression and exact final-head re-review.

| ID | Severity | Status | Finding | Required closure evidence |
| --- | --- | --- | --- | --- |
| P4-DB-001 | High | open | Global security middleware buffers every body at 512 KiB, overriding transfer/restore route limits. | Remove global aggregation; HTTP boundary tests for ordinary, 8 MiB transfer, and generated backup restore. |
| P4-DB-002 | High | open | Backup/restore materialize multiple payload-sized buffers and violate bounded-memory/streaming requirements. | Disk-staged streamed artifact/upload paths plus release cgroup peak and post-operation memory evidence. |
| P4-DB-003 | High | open | Recovery router is unreachable; apply+rollback failure reopens normal traffic. | Storage-independent authenticated recovery startup/restore; typed catastrophic failure; corrupt/future startup and rollback-failure tests. |
| P4-DB-004 | High | open | Event epoch is optional and the client never obtains or submits it. | Initial snapshots expose epoch; catch-up requires epoch+revision and rejects future cursor; multi-client restore/reconnect regression. |
| P4-DB-005 | High | open | Restore accepts altered schema-v5 databases and unexpected triggers. | Canonical-schema validation or canonical re-materialization; hostile trigger/constraint/index/table regressions. |
| P4-DB-006 | High | open | Restore cutover and epoch rotation are not crash-atomic. | Rotate/validate candidate epoch before atomic cutover or durable marker protocol; post-copy fault/reopen regression. |
| P4-DB-007 | Medium | open | Export performs N+1 queries and fully materializes output, exceeding the frozen memory ceiling. | Batched read and disk-staged or incremental response; 10,000-task latency/query/memory evidence. |
| P4-DB-008 | Medium | open | Import undo leaves import-created projects and tags. | Composite inverse with conflict checks; import/undo and late-failure atomicity regressions. |
| P4-DB-009 | Medium | open | Invalid backups enter maintenance and invalidate streams before validation. | Fully validate staged candidate before maintenance; malformed/future/hash-invalid live-stream regression. |
| P4-DB-010 | Medium | open | SSE forwarder timeout is fail-open and the reminder coordinator never pauses/joins. | Fail-closed forwarder drain and awaited reminder maintenance quiescence tests. |
| P4-SEC-001 | High | fixed | Token rotation could succeed durably while its one-time response was lost, leaving the operator unable to authenticate or retry after restart. | `token_rotation_discarded_response_retries_exactly_and_rejects_old_token_elsewhere`; `token_rotation_write_failure_keeps_current_token_and_durable_retry`; `startup_reconciles_pending_rotation_and_retains_exact_retry_receipt`; `pending_token_rotation_is_reconciled_before_process_accepts_traffic`; `token_rotation_receipt_rejects_unknown_fields_and_versions`. |
| P4-SEC-002 | Medium | fixed | `allowed-hosts.json` was truncated in place, so an interrupted update could destroy the prior valid policy. | `allowed_hosts_atomic_failure_before_rename_preserves_prior_policy`; `load_and_save_allowed_hosts_merges_cli_and_persisted`. |
| P4-SEC-003 | Medium | fixed | Concurrent backup, restore, and export operations could each create large staged artifacts. | `held_download_rejects_other_staged_operations_without_creating_files`; `held_restore_upload_rejects_staged_operations_and_cleans_up_on_cancel`. |
| P4-UI-001 | High | open | The Phase 4 frontend replaced the approved legacy Settings modal, desktop tab rail, and mobile category index with new routed full-page surfaces and the wrong tab taxonomy. | Port the legacy modal shell with exactly Essentials, Appearance, Features, Keyboard, Templates, Data, Hosted, Diagnostics; compare against the immutable Phase 4 authority scenes. |
| P4-UI-002 | High | open | Templates remain owned by Filters & Labels instead of Settings, leaving the required Templates tab absent and Quick Add navigation wrong. | One Settings Templates owner; remove the Filters & Labels rendering and update Quick Add; focused CRUD/navigation regressions. |
| P4-UI-003 | High | open | The typed settings contract omits required legacy-authority values (system theme, hex accent, default density, font family, Saturday week start, day calendar, date display choices, delete confirmation), while persisted custom shortcuts are neither safely constrained nor consumed/editable. | Correct the still-unreleased schema-v5 aggregate, API/OpenAPI and generated types; domain/API/frontend regressions; confirmed custom bindings drive working commands. |
| P4-UI-004 | Medium | open | Restore has no confirmation and token rotation/diagnostics clear use native `window.confirm`, violating the approved in-app dialog and focus behavior. | Reuse the accessible in-DOM confirmation dialog; keyboard/focus/cancel/busy regressions for all destructive flows. |
| P4-UI-005 | High | open | Phase 4 shipped no Settings functional, accessibility, responsive, multi-client, or immutable visual suite. | Focused unit tests plus Playwright functional/axe coverage and ten immutable authority scenes with ≤0.01 comparison tolerance. |
| P4-UI-006 | High | open | Several persisted settings are inert in the product: feature visibility and custom shortcuts are not wired, and task creation/display defaults are not consistently consumed. | Consumption matrix and regressions proving each shipped setting has one observable effect, with server-confirmed appearance/shortcut application only. |

## Evidence corrections

The prior `phase-4-outcome.md` is a draft and is not acceptance evidence. It contains unsupported or contradicted claims about streaming, staged restore, recovery startup, epoch use, rollback/fault tests, specialist review, supply-chain checks, and performance. It also names a non-final head. Replace it only after all ledger items are closed on the exact final phase commit.
