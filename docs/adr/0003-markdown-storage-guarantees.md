# ADR 0003: Markdown Storage Guarantees and Recovery Assumptions

- Status: Accepted
- Date: 2026-07-08

## Context

Junban supports SQLite as the default storage backend and Markdown as a Node-only,
human-readable backend behind `src/storage/interface.ts`. Markdown mode stores tasks and
metadata as files, serves reads from in-memory indexes, and writes indexes plus disk on
mutations.

Recent hardening added stricter load/import validation, recursive cleanup for destructive
task operations, transaction rollback state, and startup recovery for interrupted
rollback/restore paths. Predictable recovery artifacts beside a vault are not trustworthy
when the vault parent is writable by another local account.

## Decision

Treat Markdown storage as a portable local backend with best-effort application-level
transaction safety, not as an ACID database replacement. Composite core mutations should
continue to use `IStorage.runInTransaction()` so SQLite and Markdown share all-or-nothing
semantics at the service boundary.

Private Markdown recovery is authorized only by transaction state under the effective
user's private application-state directory. The state directory, per-vault directory,
random transaction directory, regular-file marker, marker schema, ownership, and POSIX
`0700`/`0600` modes must all match before recovery can move the live vault. Markers bind a
cryptographically random transaction and promotion identity to the resolved vault path.
Restore trees are prepared beside the vault for same-filesystem promotion, but their exact
unguessable names come only from the private marker and they must pass ownership, type, and
mode checks. If promotion fails after the live vault is moved aside, recovery first renames
the original live tree back.

Legacy sibling `.transaction-*`, `.rollback-*`, `.restore-*`, and `.failed-*` names have no
recovery authority and are neither scanned nor deleted. In shared-vault mode
(`JUNBAN_MARKDOWN_PRIVATE=false`), a transaction publishes an unguessable sibling notice
for cross-account crash detection, but the notice is only a non-destructive stop signal.
Junban does not automatically apply interrupted recovery state: startup fails so an
operator can preserve and reconcile the shared live tree manually.

## Consequences

- Markdown remains Node-only because browser paths do not have filesystem access.
- The expected writer model is a single Junban process, not concurrent external editors
  racing writes. Shared mode deliberately trades automatic crash repair for non-destructive
  operator reconciliation.
- Invalid duplicate IDs or dangling references are rejected during load/import rather than
  silently repaired.
- Old sibling recovery artifacts may remain after an upgrade; operators should inspect and
  remove them only after confirming the live vault is complete.
