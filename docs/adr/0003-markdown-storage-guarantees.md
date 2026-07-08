# ADR 0003: Markdown Storage Guarantees and Recovery Assumptions

- Status: Accepted
- Date: 2026-07-08

## Context

Junban supports SQLite as the default storage backend and Markdown as a Node-only,
human-readable backend behind `src/storage/interface.ts`. Markdown mode stores tasks and
metadata as files, serves reads from in-memory indexes, and writes indexes plus disk on
mutations.

Recent hardening added stricter load/import validation, recursive cleanup for destructive
task operations, transaction rollback artifacts, and startup recovery for interrupted
rollback/restore paths.

## Decision

Treat Markdown storage as a portable local backend with best-effort application-level
transaction safety, not as an ACID database replacement. Composite core mutations should
continue to use `IStorage.runInTransaction()` so SQLite and Markdown share all-or-nothing
semantics at the service boundary.

Markdown recovery may promote explicit `.restore-*` artifacts or marked in-progress
`.rollback-*` backups. Stale unmarked rollback artifacts are cleaned and must not replace
live committed data.

## Consequences

- Markdown remains Node-only because browser paths do not have filesystem access.
- The expected writer model is a single Junban process, not concurrent external editors
  racing writes.
- Invalid duplicate IDs or dangling references are rejected during load/import rather than
  silently repaired.
