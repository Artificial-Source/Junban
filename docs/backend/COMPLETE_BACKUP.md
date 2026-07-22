# Complete Junban Backup

The complete-backup workflow is deliberately separate from lossy Task transfer (`src/core/export.ts`, generic task import, and `/api/tasks/import`). It uses the strict `junban-complete-backup` format, version `1`, with a canonical checksum over the projected artifact.

## Projection and limits

The artifact preserves exact supported IDs, references, timestamps, and inventories for tasks/projects, tags and task-tag joins, plugin settings, non-secret app settings, chat, templates, sections, comments, activity, relations, statistics, AI memories, reminder occurrences, and operation receipts. It is capped at 16 MiB of UTF-8 and 15,000 records per category before mutation. The byte cap is an interim in-memory ceiling; larger artifacts require a future bounded-memory streaming format.

It excludes API authentication tokens, encryption key material, plugin permissions/trust grants, plugin packages and external files, and live reminder claims/leases. Claimed reminders are normalized to unowned pending authority. AI API/OAuth values are admitted only as current `enc:v2` ciphertext; portability may require re-entry of credentials because the device key is not portable.

## Restore contract

V1 restores only into a fresh or restore-ready target. Merge and overwrite are not supported. SQLite, sql.js, and Markdown restore atomically and validate identity, schema, references, inventory, checksum, size, and security projection before writes. Imported durable-receipt pruning authority and every retained receipt issuance time must be no more than the standard five-minute operation-identity allowance ahead of the trusted restore clock; future-dated authority is rejected before any data commit so a crafted artifact cannot expire subsequent mutations. Exact identity/checksum reuse replays the durable restore authority after response loss; a different identity or checksum conflicts. The authority marker is committed with restored data but is not included in a downloaded artifact.

Standalone Node/Vite restores establish a process-lifetime restart barrier. Direct sql.js flushes durable state before renderer reload. The UI keeps unknown or committed outcomes non-dismissible and retains exact-byte, same-identity retry state outside Settings mounts.

## API and UI

Authenticated `GET /api/backup/complete` downloads a sensitive artifact. Authenticated `POST /api/backup/complete` restores it and requires `Idempotency-Key`; both use sensitive `no-store` response headers. Hono, Vite-inline, and direct adapters preserve the same validation and outcome contract.

Settings > Data labels generic JSON/CSV/Markdown as **Task transfer** and presents **Complete backup** separately, with accessible download and restore confirmation. Protected Welcome recovery can hand off in order to the restore control without persisting onboarding completion.
