# ADR 0005: Local-First Sync and Non-Sync Posture

- Status: Accepted
- Date: 2026-07-08

## Context

Junban is local-first and private by default. The core app stores data locally in SQLite or
Markdown and does not require accounts, telemetry, or cloud services. Remote Server mode
lets trusted clients connect to one host that owns the backend and storage.

Remote Server mode is useful for centralized access, but it is not offline sync,
peer-to-peer replication, multi-user collaboration, or per-user authorization.

## Decision

Keep Junban's default posture as local-first, single-owner local storage. Built-in app
behavior should not imply background cloud sync or conflict resolution. Remote Server docs
and code should describe one trusted host with full-admin token holders, not a sync system.

Future sync remains opt-in and should be introduced as an explicit feature or plugin with
clear security, conflict-handling, and user-control requirements.

## Consequences

- There is no built-in offline multi-device merge/conflict resolver today.
- Features should continue to work without accounts or network access unless explicitly
  configured otherwise.
- Sync-related docs must distinguish future opt-in sync from current Remote Server access.
