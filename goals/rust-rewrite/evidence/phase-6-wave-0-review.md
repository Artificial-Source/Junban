# Phase 6 Wave 0 Review Ledger (frontend/local-browser)

Date opened: 2026-08-02

Base: `c111a3f` (`docs: record Phase 6 Wave 0 evidence`).

Scope of this fix commit: mandatory Phase 6 Wave 0 security review findings
`P6-W0-SEC-003`–`P6-W0-SEC-006` only (frontend/local-browser voice boundary).
Does not claim `P6-W0-SEC-001`, `P6-W0-SEC-002`, or final Wave 0 approval.

## Ledger

| ID              | Status | Finding                                                                                         | Resolution and focused regression evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| --------------- | ------ | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `P6-W0-SEC-003` | fixed  | Kokoro verified-cache miss still fetched unverified network bytes via `resolve/junban-blocked`. | Regenerated `kokoro-js@1.2.1` pnpm patch so the browser voice resolver uses same-origin synthetic Cache keys under `/__junban_verified_kokoro__/…` and throws on miss with zero `fetch`. Loader seeding (`load-kokoro.ts`) and `verified-model-cache.ts` match that prefix. Package artifact + behavioral tests in `tests/unit/local-voice-kokoro-cache.test.ts` prove miss makes no network calls and fail closed after Cache entry removal.                                                                                                                                                                  |
| `P6-W0-SEC-004` | fixed  | Download serialization was module-local only (not origin-wide across windows/workers).          | `download-gate.ts` now takes one exclusive Web Lock named `junban-local-model-download`. Missing `navigator.locks` fails closed with an actionable error. OPFS recheck remains inside the lock. Deterministic mock in `web-locks-mock.ts`; `verify-fetch.test.ts` proves two concurrent same-file loaders create exactly one network transfer, max lock holders = 1, and the waiter observes the post-lock verified store; also proves fail-closed without locks.                                                                                                                                              |
| `P6-W0-SEC-005` | fixed  | Crash-left nonce partials / markerless finals / orphan markers could accumulate.                | `sweepStaleArtifactsForPath` runs under the download lock before recheck/download: removes target-path partials, markerless finals, and orphan markers. Valid marker+final pairs are retained until hash re-verify rejects them. Restart-style tests in `verify-fetch.test.ts` preseed multiple crash-left artifacts and prove complete cleanup plus one valid admission after retry.                                                                                                                                                                                                                          |
| `P6-W0-SEC-006` | fixed  | Production build emitted no voice artifacts, so the checker proved nothing about deferred code. | Added build-only deferred voice probe (`src/ui/voice/local/deferred-voice-probe.ts` + `scripts/deferred-voice-probe/*`), not referenced by product `index.html`. `scripts/check-local-voice-assets.mjs` builds the probe to a temp dir, requires an exact engine/worker/support inventory, verifies production initial closure has no engine/model markers, rejects CDN/mutable/native/cross-origin worker patterns, and always cleans probe output. Vite worker alias plugin ensures ORT `?url` assets resolve inside worker bundles. Negative regressions in `tests/unit/local-voice-asset-checker.test.ts`. |

Also replaced remaining package-only `junban-blocked` OPFS/cache key roots with same-origin synthetic keys (`/__junban_verified_piper__` for Piper). Immutable manifest downloads still flow only through `ensureVerifiedFile`.

## Commands

```bash
pnpm install --frozen-lockfile
pnpm exec vitest run \
  src/ui/voice/local/verify-fetch.test.ts \
  tests/unit/local-voice-kokoro-cache.test.ts \
  tests/unit/local-voice-piper-opfs-key.test.ts \
  tests/unit/local-voice-piper-patch.test.ts \
  tests/unit/local-voice-asset-checker.test.ts \
  tests/unit/local-voice-built-assets.test.ts \
  tests/unit/local-voice-transformers-patch.test.ts \
  src/ui/voice/local/module-load.test.ts
pnpm check
pnpm audit --audit-level high
git diff --check c111a3f..HEAD
```

Production Vite manifest inspection (after `pnpm build`):

- `dist/index.html` and its static import closure contain no engine/model markers.
- Deferred probe inventory (built by the checker) contains every required loader/worker/package/support artifact.

## Not claimed

- `P6-W0-SEC-001`, `P6-W0-SEC-002`
- Final Wave 0 security approval
- Inference dogfood or real model download against the network
