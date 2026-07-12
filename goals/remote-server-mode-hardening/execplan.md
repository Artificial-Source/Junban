# Remote Server Mode Hardening ExecPlan

## Purpose / Big Picture

Make Junban's cross-device story easier and safer by documenting and tooling it as Remote Server mode: one trusted host owns the backend and storage, while other trusted devices act as clients over a private network, Tailscale/WireGuard, or HTTPS. This is not offline sync, multi-user collaboration, or peer-to-peer replication.

## Current Baseline And Evidence

- `pnpm server:lan` binds `API_HOST=0.0.0.0`, but startup rejects that unless `API_TOKEN` is set.
- Host-header validation requires client hostnames/IPs in `API_ALLOWED_HOSTS` or inferred from `API_ALLOWED_ORIGINS` when `API_HOST=0.0.0.0`.
- `src/server.ts` and `vite-api-routes/misc.ts` previously exposed diagnostics from unauthenticated `/api/health`.
- `.env.example` warns `VITE_API_TOKEN` is embedded in frontend bundles; Remote Server setup must not write it.
- Current docs already mention centralized server-backed mode, but the workflow still asks users to compose env vars manually.
- The worktree started dirty with unrelated changes in server, storage, MCP, docs, and tests. This plan must avoid reverting or overwriting those changes.

## Target Scoring Or Acceptance Contract

- Remote Server docs consistently frame the feature as single-owner remote access, not sync.
- Host setup has a non-interactive helper that generates or reuses a long token, configures `API_HOST=0.0.0.0`, configures allowed hosts/origins, avoids `VITE_API_TOKEN`, and prints exact client instructions.
- Client setup has a non-interactive helper that writes runtime frontend defaults for source-run clients without embedding the API token into build artifacts.
- Unauthenticated health endpoints return only `{ ok: true }`; diagnostics are no longer exposed there.
- Tests cover the health endpoint behavior change.
- Documentation covers token/full-admin implications, plugin-admin implications, localStorage/plain HTTP risk, and future sync separation.

## Progress

- [x] Baseline research completed: self-hosted API over private networking is the recommended current model.
- [x] Confirmed current relevant files and dirty worktree state.
- [x] Apply health endpoint hardening.
- [x] Add host/client scripts and package entries.
- [x] Update docs.
- [x] Run validation and specialist reviewers.

## Surprises & Discoveries

- Existing uncommitted work already tightened test-mode auth and loopback-only `/api/test-reset`; this plan will not modify those unrelated changes except where the health endpoint test expectations overlap.

## Decision Log With Alternatives Compared

- Decision: Keep Remote Server mode centralized and single-owner. Alternative CRDT/offline replication was rejected for this pass because it needs device identity, mutation logs, conflict semantics, and a larger storage/API redesign.
- Decision: Generate scripts around env-file setup instead of auto-writing `VITE_API_TOKEN`. Embedding a shared bearer token in a bundle would expose full admin credentials to anyone who can fetch static assets.
- Decision: Leave per-device revocable tokens as future work. The immediate safer baseline is explicit full-admin shared-token messaging plus long random token generation.
- Decision: Reduce unauthenticated `/api/health` to `{ ok: true }` rather than adding a new diagnostics endpoint in this pass. This is the smallest change that closes the current information disclosure.

## Outcomes & Retrospective

- Remote Server mode is now documented as centralized, single-owner remote access rather than offline sync or collaboration.
- `pnpm share:host`, `pnpm share:host:start`, and `pnpm share:client` provide guarded host/client setup paths without writing `VITE_API_TOKEN` into generated configs.
- Host setup generates or reuses a long `API_TOKEN`, configures `API_HOST=0.0.0.0`, writes allowed hosts/origins, validates stale build-time `VITE_API_TOKEN` sources, and prints exact client instructions.
- Client setup writes only `VITE_API_URL` and `VITE_USE_BACKEND`; users enter the shared full-admin token at runtime in Settings > Data.
- Public health routes now return only `{ ok: true }`; diagnostics remain available through authenticated or local support surfaces.
- Reviewer follow-up tightened URL/Host allowlist behavior, `export VITE_API_TOKEN` detection/removal, explicit HTTP port handling, and helper-script test coverage.

## Context And Orientation

Primary files for this pass:

- `src/server.ts`
- `vite-api-routes/misc.ts`
- `tests/api/server-error-handler.test.ts`
- `tests/vite-api-routes/misc.test.ts`
- `scripts/`
- `package.json`
- `docs/guides/SETUP.md`
- `docs/guides/SECURITY.md`
- `.env.example`
- `docs/backend/UTILS.md`
- `docs/frontend/API_LAYER.md`

## Full Plan Of Work

1. Update Hono and Vite inline health routes to return only `{ ok: true }`.
2. Update existing health tests to assert diagnostics are not exposed.
3. Add Remote Server setup scripts:
   - `share:host` writes an ignored host env file, generates/reuses `API_TOKEN`, configures allowlists, and prints a start command plus client values.
   - `share:client` writes an ignored local env file with `VITE_API_URL` only and prints instructions to enter the token in Settings > Data.
4. Add package scripts for host/client helpers.
5. Update setup/security/API/docs to consistently distinguish Remote Server mode from future true sync and document risks.
6. Run targeted tests/checks and required reviewers.

## Concrete Steps

Run or attempt:

```bash
node scripts/share-remote-server.mjs --help
node scripts/share-remote-server.mjs host --host junban.tailnet.ts.net --dry-run
node scripts/share-remote-server.mjs client --url http://junban.tailnet.ts.net:4822 --dry-run
pnpm exec vitest run tests/api/server-error-handler.test.ts tests/vite-api-routes/misc.test.ts tests/vite-api-routes/security.test.ts
pnpm exec vitest run tests/scripts/share-remote-server.test.ts tests/api/server-error-handler.test.ts tests/vite-api-routes/misc.test.ts tests/vite-api-routes/security.test.ts
pnpm docs:check
pnpm typecheck
pnpm lint
pnpm format:check
pnpm exec prettier --check scripts/share-remote-server.mjs tests/scripts/share-remote-server.test.ts
node --check scripts/share-remote-server.mjs
pnpm test
```

## Validation And Acceptance

- `node scripts/share-remote-server.mjs --help` passed.
- `node scripts/share-remote-server.mjs host --host junban.tailnet.ts.net --dry-run` passed and wrote no file.
- `node scripts/share-remote-server.mjs client --url http://junban.tailnet.ts.net:4822 --dry-run` passed and wrote no file.
- `VITE_API_TOKEN=secret node scripts/share-remote-server.mjs host --host mac.tailnet.ts.net --dry-run` correctly refused frontend-serving setup.
- `node scripts/share-remote-server.mjs host --host mac.tailnet.ts.net --url https://junban.example.com --no-serve-frontend --dry-run` printed `API_ALLOWED_HOSTS=mac.tailnet.ts.net,junban.example.com` and `Server URL: https://junban.example.com` without adding `:4822`.
- `node scripts/share-remote-server.mjs host --url http://junban.example.com --no-serve-frontend --dry-run` printed `Server URL: http://junban.example.com:4822` for direct HTTP without an explicit port.
- `node scripts/share-remote-server.mjs client --url http://junban.example.com:80 --config-file /tmp/opencode/junban-client-explicit-80.env --dry-run` preserved the explicit HTTP default-port semantics and printed `API URL: http://junban.example.com/api` without adding `:4822`.
- `pnpm exec vitest run tests/scripts/share-remote-server.test.ts tests/api/server-error-handler.test.ts tests/vite-api-routes/misc.test.ts tests/vite-api-routes/security.test.ts` passed after helper-script coverage was added: 4 files, 25 tests.
- `pnpm docs:check`, `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, explicit Prettier check for the `.mjs` script/test file, and `node --check scripts/share-remote-server.mjs` passed.
- `pnpm test` passed the full unit suite after the final explicit-port/test-cleanup/doc wording patches: 264 files, 2967 tests.
- Security, API contract, integration, docs, and test-strategy reviewer gates were run. Material findings were fixed: build-time token preflight, changelog health contract wording, `--url`/`--host` allowlist merging, `export VITE_API_TOKEN` handling, explicit HTTP port preservation, helper-script tests, and ExecPlan evidence.

## Idempotence And Recovery

- Scripts should reuse existing generated values in ignored env files unless explicit options override them.
- Generated env files are ignored by `.gitignore` and can be removed manually without affecting tracked code.
- Code changes are small route/test/doc/script edits and can be reviewed independently.

## Reviewers And Checkpoints

- Security reviewer for token handling, health endpoint exposure, and plugin-admin implications.
- API contract reviewer for `/api/health` response shape and setup scripts' API assumptions.
- Integration reviewer for host/client workflow and CORS/Host allowlist guidance.
- Docs auditor for wording, discoverability, and workflow accuracy.
- Test strategy reviewer for targeted verification adequacy.

## Artifacts And Notes

- Research artifacts from the previous investigation established the recommended baseline: self-hosted API over Tailscale/WireGuard/private LAN/HTTPS, not file sync or networked SQLite.
