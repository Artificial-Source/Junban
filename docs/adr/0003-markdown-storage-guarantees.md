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
atomic hash-bound ready record is synced. Transaction/lock/notice namespace parents are
synced at creation and removal. Every mutated live path and containing parent is tracked;
surviving files, directories, and all namespace changes are synced before marker removal.
Replay precreates recorded parent directories, restores entries, and performs the same live
sync before removing recovery authority. Version-1 authenticated tree snapshots remain
recoverable only for upgrade compatibility.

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

Task and project paths use a readable slug plus a lowercase, complete-ID encoding that is
injective on case-insensitive filesystems. Persisted IDs, not slugs or suffixes, own record
paths; an occupied destination with a different or absent owner is never overwritten.
Recognized legacy suffix/slug paths remain loadable and migrate through the touched-path
journal on the next successful write, while unknown project attachments remain in place.

Under the writer lock, a generation cache compares each recognized path's device/inode,
size, mtime/ctime, and SHA-256. Unchanged files reuse immutable parsed values; metadata-
changed files are hashed and only byte-changed files are parsed. Recognized-path discovery
still detects external additions and deletes, and full referential integrity is validated
before invoking the write callback. Disk remains authoritative over the cache.

## Consequences

- Markdown remains Node-only because browser paths do not have filesystem access.
- Transactions serialize Junban processes with the per-vault lock; concurrent external
  editors remain unsupported and can still race ordinary writes. Shared mode deliberately
  trades automatic crash repair for non-destructive operator reconciliation.
- Private and Markdown file replacement is copy-on-write at the file boundary: a complete,
  metadata-adjusted, synced sibling is atomically renamed over the live path, so failures
  before publication never truncate existing content.
- Journal/recovery work scales with touched Junban paths, not vault size. Locked refresh
  still discovers recognized paths but reparses only changed file generations. Unknown
  attachments and `.git` objects are neither cached, journaled, nor deleted; project deletion
  or migration leaves a non-empty former project directory in place after removing owned metadata.
- Invalid duplicate IDs, unknown persisted task tag names, dangling references, and occupied
  canonical-path ownership mismatches are rejected rather than silently repaired or rewritten.
- Old sibling recovery artifacts may remain after an upgrade; operators should inspect and
  remove them only after confirming the live vault is complete.
