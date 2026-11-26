# Wave 2 quality evidence

Wave 2 is open. The four correctness packages started from `1843605ec2a68caae1fa218210d27c31687a35a6` on `wave-1-refresh`. This document distinguishes work verified on the composed branch from carry-forward decisions. A green dependency check at the workspace root is not an audit of a separate authoring toolchain.

## Contract decisions

- **W2-030 — optimized guest imports.** Permit absent unused members of a recognized Junban host import. Check each present member against canonical WIT, including nominal types. Do not relax guest exports, WASI fingerprints, versioned interface IDs, profiles or permissions. This is an amendment to the import validator, not a new WIT version or permission grant. Retained signed examples and historical Phase 7 evidence remain unchanged. Acceptance requires an actual optimized, trimmed guest alongside negative interface and traversal-budget tests.

## Carry-forward decisions

- **W2-056 — Wave 4, plugin authoring.** History and local-day semantics are new capabilities, not a repair to the current WIT contract. Specify their semantics and validate two independently authored plugins before advertising support.
- **W2-057 — Wave 4, first use and mobile calendar.** Improve phone Day/Week navigation and connection guidance. Verify readable titles on a 390 px screen and a usable path from the empty landing page without displaying secrets.
- **W2-058 — Wave 4, automation usability.** Improve command examples, range/permutation terminology and server identification through real clients; keep exact-ID and scope boundaries. Current safety annotations and reminder behavior have a separate Wave 2 acceptance case.
- **W2-059 — Wave 4, measured frontend and discovery cost.** Trace the refreshed build before changing voice dependencies, adding caches or splitting cold routes. The old byte counts are not budgets.
- **W2-060 — Phase 8, desktop.** Evaluate IPC, packaged host, updater, resume, native controls and process-tree memory on native targets. Hosted transport, file protection and scheduling do not move to this gate.
- **W2-061 — Code-health reserve.** A generic repository layer or broad frontend split lacks a demonstrated behavioral benefit. Revisit when changing an actual operation; preserve the bounded single-writer queue and rollback tests.
- **W2-062 — Performance reserve.** Remaining repeated decode, scan and fingerprint work needs owner-level profiles. Do not remove integrity or authority checks to claim a saving.
- **W2-063 — Wave 4 authoring and lower-risk follow-up.** Keep the historical signed examples reproducible; supply a clean audited TypeScript starter and direct new authors to it. Keep lossless CSV distinct from any future spreadsheet-safe mode. Invalid-auth response classification is documented; diagnostic coalescing remains separate from access control.

### W2-063: independent lockfiles

At the starting SHA, `cargo audit` 0.23.0 with RustSec database `b9b8a3c2cb1f2a3c76ab17a551193568c9f8b7a4` returned zero vulnerabilities and zero warnings for all four standalone `Cargo.lock` files: the SDK Rust and Slice 2E consumers and the automation and Pomodoro references. These are separate from `Cargo.lock` at the workspace root.

With npm 11.18.0, `npm audit --package-lock-only --ignore-scripts --audit-level=high` exited **1** in both `crates/junban-plugin-sdk/consumers/typescript` and `plugins/reference/import-typescript`. Each reports one critical and three moderate affected packages (including transitive dependents), on the build-time `decompress@4.2.1` graph. The audit suggests changing the ComponentizeJS/JCO toolchain; a silent lockfile rewrite would invalidate the retained reference build inputs. Neither the Rust host nor the installed WebAssembly component executes that npm toolchain. This is an **open author/build-host risk**, not a passing audit or a waiver.

**Owner decision:** do not reopen the signing ceremony, regenerate artifacts or change historical locks here. Wave 4's new starter must pin ComponentizeJS 0.24.0 or later and JCO 1.42.0 or later, pass its own `npm audit`, and be linked from the TypeScript reference README. Version numbers alone do not establish that a future dependency graph is clean.
