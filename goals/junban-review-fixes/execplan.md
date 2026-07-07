# Junban Review Fixes ExecPlan

## Purpose / Big Picture

The local branch contains a broad remediation commit that passed `pnpm check`, but follow-up review found several material issues that still need a focused fix pass. This plan tracks the smallest safe changes for auth/test reset exposure, Markdown rollback recovery, transaction scoping, migration FK safety, JSON Schema validation parity, Vite provider route decoding, and date-only validation.

## Scope And Non-Goals

Scope:

- Remove test/E2E global API auth bypasses while keeping local E2E reset usable.
- Make `/api/test-reset` test/E2E-only, authenticated by normal API middleware, and loopback-only.
- Prevent stale Markdown `.rollback-*` backups from replacing committed live data.
- Wrap destructive task/project/tag delete cascades in storage transactions.
- Preflight SQLite foreign key integrity before Node migrations disable FK checks.
- Preserve JSON Schema open-object semantics during AI tool validation.
- Decode Vite inline AI provider names consistently with Hono routes.
- Reject malformed date-only due dates.
- Add focused regression tests and documentation updates for behavior changes.

Non-goals:

- Redesigning local API authentication or introducing a new reset-token contract.
- Redesigning Markdown transactions beyond a minimal startup marker for rollback recovery.
- Broad migration repair/backfill for arbitrary corrupt databases.
- Expanding JSON Schema support beyond the subset already converted plus `additionalProperties`.

## Progress Checklist

- [x] Patch auth/test-reset gating in standalone and Vite API paths.
- [x] Patch E2E helpers to bootstrap runtime API sessions before reset.
- [x] Patch Markdown rollback recovery and transaction-scoped destructive deletes.
- [x] Patch migration FK preflight, JSON Schema conversion, provider decoding, and date-only validation.
- [x] Add targeted regression tests.
- [x] Update relevant docs.
- [x] Run targeted tests, typecheck, docs check, and a final broad check when feasible.

## Decision Log

- Keep `/api/session-token` and `/api/health` as the only unauthenticated API exceptions. `NODE_ENV=test` and `E2E_MODE=true` must not disable auth for normal API routes.
- Keep `/api/test-reset` available only in test/E2E mode, but require the normal runtime/configured API credential and a loopback client.
- Treat Markdown `.restore-*` artifacts and marked in-progress `.rollback-*` backups as authoritative recovery inputs. Bare `.rollback-*` files are post-commit cleanup debris and must not overwrite live state on startup.
- Preserve existing `jsonSchemaToZod()` raw-shape behavior for compatibility, but use the full-object converter for direct AI execution and MCP tool registration so top-level `additionalProperties` semantics match JSON Schema.

## Validation Matrix

- Auth/test reset: `tests/vite-api-routes/security.test.ts`, `tests/vite-api-routes/misc.test.ts`, `tests/api/server-error-handler.test.ts`.
- Storage/core: `tests/storage/markdown-backend.test.ts` plus existing service coverage.
- Migration: `tests/db/migrations.test.ts`.
- AI/schema/provider: `tests/mcp/schema-converter.test.ts`, `tests/mcp/tools.test.ts`, `tests/ai/tools.test.ts`, `tests/vite-api-routes/ai.test.ts`.
- Date validation: `tests/core/types.test.ts`.
- Docs/build health: `pnpm typecheck`, `pnpm docs:check`, `pnpm check`.

## Validation Evidence

- `pnpm vitest run tests/storage/markdown-backend.test.ts` passed after the marker-based rollback recovery refinement: 1 file, 70 tests.
- `pnpm vitest run tests/vite-api-routes/security.test.ts tests/vite-api-routes/misc.test.ts tests/api/server-error-handler.test.ts tests/storage/markdown-backend.test.ts tests/core/types.test.ts tests/mcp/schema-converter.test.ts tests/ai/tools.test.ts tests/vite-api-routes/ai.test.ts tests/db/migrations.test.ts` passed: 9 files, 156 tests.
- `pnpm typecheck` passed.
- `pnpm docs:check` passed: 32 markdown files.
- `pnpm check` passed after formatting `src/storage/markdown-backend.ts`: lint, format, docs, typecheck, and 263 test files / 2955 tests.
- `pnpm vitest run tests/storage/markdown-backend.test.ts tests/mcp/tools.test.ts tests/mcp/schema-converter.test.ts tests/ai/tools.test.ts` passed after the reviewer follow-up fixes: 4 files, 115 tests.
- `pnpm vitest run tests/vite-api-routes/security.test.ts tests/vite-api-routes/misc.test.ts tests/api/server-error-handler.test.ts tests/storage/markdown-backend.test.ts tests/core/types.test.ts tests/mcp/schema-converter.test.ts tests/mcp/tools.test.ts tests/ai/tools.test.ts tests/vite-api-routes/ai.test.ts tests/db/migrations.test.ts` passed after the final reviewer follow-ups: 10 files, 165 tests.
- `pnpm typecheck` and `pnpm docs:check` passed after the final reviewer follow-ups.
- `pnpm check` passed after formatting `src/mcp/tools.ts`: lint, format, docs, typecheck, and 263 test files / 2957 tests.
- Final specialist storage/database reviewer gate found no material issues after the marker/precedence fix; residual gaps are limited to additional fault-injection coverage and multiple-marker ambiguity.
- Final specialist API/schema reviewer gate found no material issues after MCP switched to `jsonSchemaToZodObject()`; residual gaps are limited to future raw-shape callers and additional list/load/unload parity assertions.
- A final `pnpm check` rerun against the current mixed worktree passed: lint, format, docs, typecheck, and 263 test files / 2957 tests.

## Reviewer Checkpoints

- [x] Security-sensitive auth/test-reset changes reviewed for unauthenticated mutation and destructive test endpoint exposure; no material findings remained.
- [x] Storage and migration changes reviewed for data loss and migration safety; no material findings remained after the marker precedence follow-up.
- [x] API/schema changes reviewed for consumer-visible validation changes; no material findings remained after MCP full-object registration.

## Final Verdict

Implementation complete for this focused fix pass. The original broad remediation commit remains local and unpushed; this plan's changes are additional uncommitted remediation work pending user review/commit.
