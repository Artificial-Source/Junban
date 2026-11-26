# Wave 2 quality evidence

Wave 2 is open. The four correctness packages started from `1843605ec2a68caae1fa218210d27c31687a35a6` on `wave-1-refresh`. This document distinguishes work verified on the composed branch from carry-forward decisions. A green dependency check at the workspace root is not an audit of a separate authoring toolchain.

## Contract decisions

- **W2-030 — optimized guest imports.** Permit absent unused members of a recognized Junban host import. Check each present member against canonical WIT, including nominal types. Do not relax guest exports, WASI fingerprints, versioned interface IDs, profiles or permissions. This is an amendment to the import validator, not a new WIT version or permission grant. Retained signed examples and historical Phase 7 evidence remain unchanged. Acceptance requires an actual optimized, trimmed guest alongside negative interface and traversal-budget tests.

## Storage, transfer and planning

Focused Linux tests ran against the storage package ending at `3e9d8a95f1`; plugin backup compatibility used the shared validation contract at `1c3d6efaa9`. The historical profile fixture uses original Junban DDL and receipts, not a user profile. The following names identify the regressions; the resource measurement is not a hosted memory claim.

- **W2-001 — undo:** `undo_and_redo_two_task_edits_follow_compensating_versions` and `undo_create_preserves_each_uncaptured_comment_child_and_relation` cover chained compensation and changes belonging to another writer.
- **W2-002 — dependency cycles:** `undo_deleted_closure_rolls_back_all_restored_edges_on_cycle` and `prior_cyclic_profile_preserves_original_until_operator_resolves_edges` cover rollback, repeated opens, preservation of one verified original and an operator-selected repair.
- **W2-003 — import event limits:** `transfer_event_tags_at_limit_and_overflow_replay_exactly` and `transfer_historic_import_and_undo_survive_backup_restore_and_replay` cover both newly emitted and historical material.
- **W2-004 — upgrades:** `phase1_original_worker_reopens_replays_backs_up_and_restores`, `phase1_worker_resumes_partial_upgrade_and_repairs_current_historical_receipts` and `phase1_worker_mid_upgrade_failure_leaves_recoverable_original` exercise real owner transitions.
- **W2-005 — plugin history:** `restore_accepts_only_corroborated_legacy_plugin_reconciliation` and `backup_restores_a_scheduled_retry_but_rejects_an_active_error_snapshot` distinguish narrowly recoverable history from contradictory metadata.
- **W2-006 — bounded validation:** `restore_catalog_gate_rejects_inert_noncanonical_and_oversized_metadata` checks schema identity before semantic reads. `backup_streams_large_rows_and_checks_the_row_after_the_old_page_boundary` observed a largest borrowed receipt pair of 20,786 bytes versus 1,148,968 bytes of former per-page string capacities on the same fixture.
- **W2-007 — restore staging and clock:** `restore_rejects_invalid_manifest_and_sync_failure_without_leaking_candidate` and `restore_preserves_ahead_of_clock_plugin_timestamps_and_rotates_epoch` cover cleanup and safe normalization.
- **W2-008 — restored approvals:** `restore_and_restart_do_not_recover_imported_dispatch_authority` verifies that imported history cannot dispatch on startup. Normal local crash recovery has a separate server test.
- **W2-009 — publication:** `outer_commit_publishes_in_order_despite_dropped_and_reversed_replies` and `service_ai_session_publishes_once_and_receipt_replay_does_not` cover ordered, once-only notification independently of request completion.
- **W2-010 — recurrence:** `recurrence_recompletion_preserves_edited_successors_after_receipt_expiry`, `task_schedule_writes_reject_unresolvable_timezone` and `monthly_anchor_numeric_decode_enforces_civil_day_bounds` cover lineage and input bounds.
- **W2-011 — reminder claims:** `reminder_claim_recovers_same_term_at_expiry_with_backoff` and `reminder_recovery_ignores_legacy_stale_occurrences` distinguish expired delivery authority from a dismissed or rescheduled reminder.
- **W2-012 — transfer round trips:** `transfer_paged_native_exports_reimport_lossless_text_and_tags`, `transfer_uses_only_source_names_for_swap_and_chain_mappings` and `transfer_decoder_limit_never_partially_applies` cover real exports, mapping collisions and bounded failure.
- **W2-013 — planning:** `daily_planning_limits_candidates_not_workspace_history` and `planning_projection_comparisons_scale_linearly` check the eligible-set limit and linear projection, rather than extrapolating timing from a small database.
- **W2-014 — quick entry:** `quick_entry_parses_complete_temporal_suffixes_without_losing_title_words` and `quick_entry_does_not_turn_unsupported_recurrence_into_a_one_off` protect title text and complete date expressions.

## Carry-forward decisions

- **W2-056 — Wave 4, plugin authoring.** History and local-day semantics are new capabilities, not a repair to the current WIT contract. Specify their semantics and validate two independently authored plugins before advertising support.
- **W2-057 — Wave 4, first use and mobile calendar.** Improve phone Day/Week navigation and connection guidance. Verify readable titles on a 390 px screen and a usable path from the empty landing page without displaying secrets.
- **W2-058 — Wave 4, automation usability.** Improve command examples, range/permutation terminology and server identification through real clients; keep exact-ID and scope boundaries. Current safety annotations and reminder behavior have a separate Wave 2 acceptance case.
- **W2-059 — Wave 4, measured frontend and discovery cost.** Trace the refreshed build before changing voice dependencies, adding caches or splitting cold routes. The old byte counts are not budgets.
- **W2-060 — Phase 8, desktop.** Evaluate IPC, packaged host, updater, resume, native controls and process-tree memory on native targets. Hosted transport, file protection and scheduling do not move to this gate.
- **W2-061 — Code-health reserve.** A generic repository layer or broad frontend split lacks a demonstrated behavioral benefit. Revisit when changing an actual operation; preserve the bounded single-writer queue and rollback tests.
- **W2-062 — Performance reserve.** Remaining repeated decode, scan and fingerprint work needs owner-level profiles. Do not remove integrity or authority checks to claim a saving.
- **W2-063 — Wave 4 authoring and lower-risk follow-up.** Keep the historical signed examples reproducible; supply a clean audited TypeScript starter and direct new authors to it. Keep lossless CSV distinct from any future spreadsheet-safe mode. Invalid-auth response classification is documented; diagnostic coalescing remains separate from access control.

### W2-063: independent lockfiles

At the starting SHA, `cargo audit` 0.23.0 with RustSec database `b9b8a3c2cb1f2a3c76ab17a551193568c9f8b7a4` returned zero vulnerabilities and zero warnings for all four standalone `Cargo.lock` files: the SDK Rust and Slice 2E consumers and the automation and Pomodoro references. These are separate from `Cargo.lock` at the workspace root.

With npm 11.18.0, `npm audit --package-lock-only --ignore-scripts --audit-level=high` exited **1** in both `crates/junban-plugin-sdk/consumers/typescript` and `plugins/reference/import-typescript`. Each reports one critical and three moderate affected packages (including transitive dependents), on the build-time `decompress@4.2.1` graph. The audit suggests changing the ComponentizeJS/JCO toolchain; a silent lockfile rewrite would invalidate the retained reference build inputs. Neither the Rust host nor the installed WebAssembly component executes that npm toolchain. This is an **open author/build-host risk**, not a passing audit or a waiver.

**Owner decision:** do not reopen the signing ceremony, regenerate artifacts or change historical locks here. Wave 4's new starter must pin ComponentizeJS 0.24.0 or later and JCO 1.42.0 or later, pass its own `npm audit`, and be linked from the TypeScript reference README. Version numbers alone do not establish that a future dependency graph is clean.
