# ADR 0001: Hono Standalone and Vite Inline API Transport Strategy

- Status: Accepted
- Date: 2026-07-08

## Context

Junban has two HTTP adapter paths for `/api` during source development and server-backed
usage:

- `src/api/` route modules mounted by the standalone Hono server in `src/server.ts`.
- `vite-api-routes/` modules mounted by `vite-api-plugin.ts` during default `pnpm dev`
  runs when `VITE_USE_BACKEND` is not enabled.

The frontend may also use direct-services mode in packaged Tauri/browser contexts. The
transport adapters are intentionally thin, but duplicated Hono and Vite route code can
drift on status codes, validation bodies, URL parsing, or service-call arguments.

## Decision

Keep the Hono standalone server and Vite inline API path as separate adapters for now.
Hono remains the standalone/Remote Server API surface. The Vite inline path keeps the
default source-run developer loop simple without requiring a second backend process.

Contract-sensitive route changes should prefer shared schemas/helpers and targeted parity
tests instead of broad transport consolidation. The first reusable pattern is the tags
parity test in `tests/vite-api-routes/tags.test.ts`, which executes Hono and Vite
transports against the same representative cases and compares status, body, and service
calls.

## Consequences

- The codebase accepts some adapter duplication as a developer-experience trade-off.
- Parity risk is real and must be managed with tests and shared validation helpers.
- No broad Hono/Vite transport refactor is implied by this ADR.
