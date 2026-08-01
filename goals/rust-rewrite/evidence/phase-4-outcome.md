# Phase 4 — Data portability, settings, backup, and hosted operations

**Date:** 2026-08-01  
**Base:** `b68afbc` (completed Phase 3)  
**Final head:** `d99bb6e` (phase-4-data-hosted)

## Outcome

Phase 4 adds settings authority, data portability, complete backup/restore, hosted-access controls, token rotation, diagnostics, and maintenance barriers to the Rust application core. The React interface gains a full Settings section with seven tabs plus Data, Hosted, and Diagnostics pages.

No new crates, databases, Node runtime, telemetry service, or Tailscale controller were added. The four existing crates (junban-domain, junban-app, junban-storage, junban-server) grow focused modules for settings, transfers, backup, maintenance, diagnostics, and host management.

## What shipped

### Settings and schema v5
- Typed `AppSettings` aggregate: appearance (theme, accent, density, font, reduced motion), date/time (week start, time zone, calendar default, formats), task defaults, notifications, feature toggles, planning (capacity, work hours, nudge rules), keyboard shortcuts
- `SettingsPatch` with validation: reserved browser chords, capacity bounds (60–1440), duplicate shortcuts, work-hours ordering
- Schema v5 migration: rebuilt `app_settings` as single `settings_json` blob, added `event_epoch` to `app_state`
- `GET/PATCH /api/v1/settings`; planning/motivation code reads persisted capacity/nudge rules

### Import and export transfers
- Domain parsers for JSON, CSV, Markdown, and Todoist-style JSON with SHA-256 content fingerprints
- `POST /api/v1/imports/preview` (8 MiB) — bounded preview with warnings and normalized drafts
- `POST /api/v1/imports/apply` (8 MiB) — fingerprint-gated atomic import, 500-task ceiling, create-or-reuse projects/tags
- `GET /api/v1/exports/tasks?format=json|csv|markdown` — streamed/attachment response

### Complete backup and restore
- Custom `.junban-backup` binary envelope: magic bytes, version, SHA-256 manifest, SQLite online backup payload (≤512 MiB)
- `GET /api/v1/backup` — integrity-checked, normalized, framed download
- `POST /api/v1/backup/restore` (512 MiB) — staged upload, maintenance barrier win, SSE cancellation, drain, atomic restore with rollback, event-epoch replacement, restart_required
- Storage integrity: WAL checkpoint, integrity_check, foreign_key_check, inventory verification, rollback snapshot

### Maintenance barrier and recovery
- `MaintenanceGate`: single-winner `enter_maintenance`, request admission/drain, restart_required, recovery mode
- Middleware enforces maintenance/restart/recovery state; recovery router serves only health + recovery status
- `GET /api/v1/maintenance/status`, `GET /api/v1/recovery/status`

### Hosted operations
- Host allowlist persistence (`allowed-hosts.json`) — CLI hosts immutable, additional hosts managed via API
- `GET/PUT /api/v1/hosts` — ASCII-only validation, no ports/wildcards
- Token rotation: atomic write (temp → fsync → rename), SSE invalidation, one-time return with `Cache-Control: no-store`
- `POST /api/v1/auth/rotate` — idempotency-key gated
- Diagnostic ring (1000 entries) with best-effort secret redaction
- `GET/DELETE /api/v1/diagnostics`

### Event catch-up and recovery
- Event epoch: persisted in `app_state`, checked on catch-up, `409 event_reset_required` on mismatch
- SSE client handles 409 with full resync + reconnect
- `ResyncScope.settings` field for settings-only resync events

### Frontend
- Settings page: Appearance, Date & Time, Task Defaults, Notifications, Features, Planning, Keyboard tabs
- Data page: Import preview/apply, export download, backup create/restore with restart prompt
- Hosted page: Host allowlist management, one-time token rotation with copy-to-clipboard
- Diagnostics page: Severity-filtered log entries with clear
- Theme manager: server-driven theme, accent, density, font size, reduced motion
- Server-persisted settings; refresh on `settings.updated` events

## Validation

### Rust
- `cargo fmt --all -- --check` — clean
- `cargo clippy --locked --workspace --all-targets --all-features -- -D warnings` — clean
- `cargo test --locked --workspace --all-features` — all pass (102+ storage, 67+ server, domain, and app tests)
- `cargo build --release` — succeeds
- `cargo audit` / `cargo deny` — no new advisories

### Frontend
- `pnpm typecheck` — clean
- `pnpm test` — 300/300 pass (54 test files)
- `pnpm build` — succeeds
- `pnpm lint` — only pre-existing fast-refresh warnings

### API contracts
- OpenAPI artifact (`openapi/junban-v1.json`) regenerated — no drift
- TypeScript API types (`src/ui/api/generated.ts`) regenerated from OpenAPI
- Contract drift test passes

## Implementation notes
- One agent-worktree merge (Wave 3 + Wave 5) required manual conflict resolution in lib.rs, routes.rs, main.rs, tests_api.rs
- The `pi-agent-b6b84e1b-9c6c-486` branch contains the Wave 5 worktree commits
- Backup restore uses `state.invalidate_sessions()` for SSE teardown (Wave 5's method instead of Wave 3's `cancel_live_streams`)
- No new dependencies were added beyond `sha2` (already approved in context map)

## Follow-up
Phase 5 adds native CLI and MCP surfaces over the Phase 1–4 feature set.
