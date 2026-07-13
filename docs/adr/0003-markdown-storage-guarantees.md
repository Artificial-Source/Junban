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
`0700`/`0600` modes must all match before recovery can touch the live vault. Markers bind a
cryptographically random transaction identity to the resolved vault path. Version-2
transactions journal each vault-relative path lazily before its first mutation: original
bytes or symlink target, object type, owner/group/mode/timestamps, and containing-directory
metadata. An entry becomes replayable only when its payload and record are synced and an
atomic hash-bound ready record is synced. Marker removal plus directory sync is the commit
point; otherwise ready entries replay in reverse. Version-1 authenticated tree snapshots
remain recoverable only for upgrade compatibility.

Legacy sibling `.transaction-*`, `.rollback-*`, `.restore-*`, and `.failed-*` names have no
recovery authority and are neither scanned nor deleted. In shared-vault mode
(`JUNBAN_MARKDOWN_PRIVATE=false`), a transaction first acquires one fixed per-vault
exclusive sibling lock before journal setup, then publishes an unguessable sibling
notice for cross-account crash detection. Overlapping Junban writers fail before their
callbacks, and the lock is released last only after commit or rollback is verified. A
crash, rollback failure, or ambiguous cleanup retains the lock/notice as a
non-destructive stop signal.
Junban does not automatically apply interrupted recovery state: startup fails so an
operator can preserve and reconcile the shared live tree manually.

## Consequences

- Markdown remains Node-only because browser paths do not have filesystem access.
- Transactions serialize Junban processes with the per-vault lock; concurrent external
  editors remain unsupported and can still race ordinary writes. Shared mode deliberately
  trades automatic crash repair for non-destructive operator reconciliation.
- Private and Markdown file replacement is copy-on-write at the file boundary: a complete,
  metadata-adjusted, synced sibling is atomically renamed over the live path, so failures
  before publication never truncate existing content.
- Transaction recovery work scales with touched Junban paths, not vault size. Unknown
  attachments and `.git` objects are neither journaled nor deleted; project deletion leaves
  a non-empty former project directory in place after removing Junban-owned metadata.
- Invalid duplicate IDs or dangling references are rejected during load/import rather than
  silently repaired.
- Old sibling recovery artifacts may remain after an upgrade; operators should inspect and
  remove them only after confirming the live vault is complete.
