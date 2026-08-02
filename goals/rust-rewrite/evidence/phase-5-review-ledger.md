# Phase 5 Review Ledger

Date opened: 2026-08-01

Wave 1 security-review base: `4a6cc08` (`feat: add scoped automation credentials and route authorization`).

## Security gate (post-Wave 1)

Required by `P5-PLAN-001`. Scope:

- credential persistence (strict versioned private file, atomic replace, fail-closed load)
- one-time secret output (`--write-token`, no argv/stdout/JSON secret)
- authenticated target selection and redirect rejection
- principal derivation (operator vs automation)
- exhaustive route allow/deny matrix and pre-body authorization

| ID           | Status             | Finding                                                                                                                                                                              | Resolution and focused regression evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `P5-SEC-000` | fixed and approved | Wave 1 security specialist review of credential trust boundary                                                                                                                       | The required specialist gate completed and produced `P5-SEC-001`–`P5-SEC-004`; an exact-delta recheck approved all four verified material fixes below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `P5-SEC-001` | fixed              | `junban auth create` deleted its only durable secret after post-commit transport/body/decode ambiguity or normalized-response mismatch.                                              | The CLI now validates and canonicalizes label, scopes, and expiry before token-file creation; serializes one request once; and reuses one credential ID, bearer, operation ID, and exact request bytes for one bounded reconciliation retry. Any unresolved ambiguous or mismatched outcome retains the token file and returns `credential_create_outcome_unknown` with the possible live credential ID and list/revoke guidance. `auth_create_list_revoke_round_trip_keeps_token_off_stdout` proves whitespace-label canonical success; `committed_truncated_response_reconciles_exact_request_and_keeps_token_file` proves exact reconciliation after commit plus truncated response; `repeated_ambiguity_retains_secret_and_reports_possible_live_id` proves bounded repeated ambiguity, retained secret, and actionable reporting; `auth_create_validates_expiry_before_creating_token_file` proves pre-acceptance validation. |
| `P5-SEC-002` | fixed              | Token-file creation chmodded arbitrary existing output parents to `0700`.                                                                                                            | Token output no longer calls the profile-directory helper. Existing parents are only checked to be directories and never mutated. If absent, only missing path components are created and every newly created destination directory is made `0700`; the target remains exclusive `0600` on Unix. `existing_parent_modes_are_never_changed_on_success_or_failure` asserts complete `0755` and `02775` modes across successful creation and injected credential-file failure; `newly_created_destination_parent_is_private` covers the new-parent and target modes.                                                                                                                                                                                                                                                                                                                                                                  |
| `P5-SEC-003` | fixed              | Windows token output inherited an arbitrary DACL and was not guaranteed owner-private.                                                                                               | A cfg-Windows `windows-sys 0.61.2` implementation opens the new empty file with `WRITE_DAC`, obtains its owner, builds one owner full-access ACE, and applies a protected DACL before writing bytes; any ACL failure removes the empty file and stops before registration. `privacy_failure_is_before_secret_write_and_removes_empty_file` is the portable fail-closed seam. The cfg-Windows branch of process integration `auth_create_list_revoke_round_trip_keeps_token_off_stdout` inspects the native descriptor and requires a protected, non-inherited, one-ACE owner DACL. This Windows-native assertion was added but was not run on Linux. Official API citations are in `docs/security.md`.                                                                                                                                                                                                                             |
| `P5-SEC-004` | fixed              | Successful Windows credential revoke could report before replacement was crash-durable because ordinary rename had no Windows write-through and non-Unix directory sync was a no-op. | The shared atomic private-file helper keeps Unix file-fsync + rename + directory-fsync and uses cfg-Windows `MoveFileExW` with `MOVEFILE_REPLACE_EXISTING` plus `MOVEFILE_WRITE_THROUGH` after syncing a protected owner-only temporary file. Credential memory is still assigned only after replacement succeeds. `revoke_replace_failure_keeps_credential_in_memory` injects replacement/write-through failure and proves the revoked credential remains authoritative in memory. Official API semantics are cited in `docs/security.md`.                                                                                                                                                                                                                                                                                                                                                                                        |

## Validation for this fix commit

Focused Linux regressions passed with:

```bash
cargo test -p junban-cli --lib --test cli_auth
cargo test -p junban-server credentials::tests:: --lib
```

Broad validation passed:

- `cargo fmt --all -- --check`;
- `cargo clippy --locked --workspace --all-targets --all-features -- -D warnings`;
- `cargo test --locked --workspace --all-features` — **431 passed**;
- `cargo build --locked --release -p junban-server -p junban-cli -p junban-mcp`;
- `cargo audit` and `cargo deny check` — no advisories or policy failures (existing duplicate-version and unmatched-allowance warnings only);
- `pnpm lint`, `pnpm typecheck`, `pnpm test` (**345 passed**), `pnpm build`, and `pnpm audit:dependencies`;
- `pnpm contract:check`, `pnpm check:docs`, `pnpm check:runtime-boundary`, targeted Prettier checks for changed security/review docs, `git diff --check`, a repository automation-token scan, and a changed-file local-path privacy scan.

The aggregate `pnpm check` was also attempted, but its repository-wide Prettier step reports two already-unformatted committed files outside this fix (`docs/architecture.md` and `phase-5-context-map.md`). All remaining constituent checks were run separately and passed; those unrelated documents were not reformatted in this focused security commit.

A full `x86_64-pc-windows-gnu` workspace check was attempted after installing the Rust standard-library target, but this Linux host has no `x86_64-w64-mingw32-gcc`; the check stopped while compiling bundled SQLite before reaching workspace crates. A dependency-isolated `windows-sys 0.61.2` target check of the exact API signatures/types used by the ACL, DACL-inspection, and write-through replacement code passed. The Windows-native ACL integration assertion was not run on Linux.

## Wave 2 note

Wave 2 did not reopen the Wave 1 security gate. No new material security findings were opened during catalog/CLI implementation. Validation for the Wave 2 temporary commit is recorded in the commit message and `phase-5-context-map.md` Wave 2 result.

## Disposition rules

- Every material finding receives a stable ID and `open` / `fixed` / `rejected` / `deferred` disposition.
- Fixed findings require a focused regression test before closure.
- No ledger ID may be silently deferred.
