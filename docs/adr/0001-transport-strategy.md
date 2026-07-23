# ADR 0001: Hono Standalone and Vite Inline API Transport Strategy

- Status: Accepted
- Date: 2026-07-08

## Context

Junban has two HTTP adapter paths for `/api` during source development and server-backed
usage:

- `src/api/` route modules mounted by the standalone Hono server in `src/server.ts`.
- `vite-api-routes/` modules mounted by `vite-api-plugin.ts` during default `pnpm dev`
  runs when `VITE_USE_BACKEND` is not enabled.

An internal direct-services adapter remains under focused characterization; active browser transports use Vite/Hono, and packaged Tauri uses Hono through its verified loopback server. The
transport adapters are intentionally thin, but duplicated Hono and Vite route code can
drift on status codes, validation bodies, URL parsing, or service-call arguments.

## Decision

Keep the Hono standalone server and Vite inline API path as separate adapters for now.
Hono remains the standalone/Remote Server API surface. The Vite inline path keeps the
default source-run developer loop simple without requiring a second backend process.

Contract-sensitive domains use typed, transport-neutral operations rather than duplicating
validation and service orchestration. Tasks, projects, tags, sections, templates, and stats
now delegate to `src/application/operations.ts`, which owns Zod/input parsing, URL/ID
decoding, typed application errors, and mutation outcomes. HTTP status/envelope mapping stays
in API response mappers. Hono and Vite keep their separate route matchers and explicit security
middleware; Vite resolves lazy services inside canonical response handling, while internal
direct-service adapters use a runtime-scoped idempotent mutation/persistence gateway.

`tests/api/transport-parity.test.ts` executes equivalent success, validation, not-found,
internal-syntax, and typed-conflict contracts through all three adapters, plus transport-specific
bootstrap and committed-persistence-pending retry coverage. Unmigrated domains continue to use
targeted shared helpers and parity tests until their ownership milestones converge them.

## Consequences

- The codebase accepts route-matching duplication as a developer-experience trade-off, but not duplicated application validation or error policy in converged domains.
- Parity risk is managed by the three-adapter contract suite and focused route tests.
- Authentication remains outside application operations and cannot be bypassed by transport convergence.
- Remaining domains can migrate incrementally without a wholesale server rewrite.
