# Rust Dependency Audit Policy

`src-tauri/audit-allowlist.json` is the machine-checked source of truth for Rust advisory triage. Run:

```bash
pnpm rust:audit
cd src-tauri && cargo check --locked
```

The checker consumes `cargo audit --json` and enforces these invariants:

- any vulnerability is release-blocking;
- informational warnings are matched by exact advisory, crate, version, and category (not by blanket category ignores);
- every accepted warning records dependency path, impact, reachability, checked versions, upgrade trigger, owner, next review, and expiry;
- a new warning, changed version, stale exception, overdue review, or expired policy fails.

## 2026-07-12 Triage

The initial 18 warnings were handled as follows:

- `RUSTSEC-2026-0190` (`anyhow` unsoundness) was fixed by upgrading the resolved crate from 1.0.102 to 1.0.103.
- Tauri was safely patch-upgraded from 2.11.2 to 2.11.5 and `tauri-build` from 2.6.2 to 2.6.3. The three direct Tauri plugins were checked and were already at their current releases.
- 10 GTK3 unmaintained advisories remain in Tauri's Linux WebKit/tray/window stack.
- `RUSTSEC-2024-0370` remains in GTK3's compile-time macro path.
- 5 rust-unic unmaintained advisories remain through `tauri-utils -> urlpattern`.
- `RUSTSEC-2024-0429` remains because Tauri's GTK3 stack resolves `glib 0.18.5`, while the fix requires `glib >=0.20.0`. Junban does not directly call `VariantStrIter`, but transitive reachability cannot be disproven, so the exception records the impact rather than treating it as harmless.

All 17 remaining exact records and their upgrade triggers are in the JSON policy. The next scheduled review is 2026-08-12 and the policy expires 2026-10-12. Every Tauri patch release should trigger an earlier review. Do not extend dates without re-running the audit, checking current crate releases/dependency paths, and updating the evidence fields.
