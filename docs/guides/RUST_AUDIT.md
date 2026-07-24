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

## 2026-07-23 Triage

The initial 18 warnings were handled as follows:

- `RUSTSEC-2026-0190` (`anyhow` unsoundness) was fixed by upgrading the resolved crate from 1.0.102 to 1.0.103.
- Tauri was safely patch-upgraded from 2.11.2 to 2.11.5 and `tauri-build` from 2.6.2 to 2.6.3. Tauri 2.11.5 and the three direct Tauri plugins remained current at this review.
- 10 GTK3 unmaintained advisories remain in Tauri's Linux WebKit/tray/window stack.
- `RUSTSEC-2024-0370` remains in GTK3's compile-time macro path.
- 5 rust-unic unmaintained advisories remain through `tauri-utils -> urlpattern`.
- `RUSTSEC-2024-0429` / `GHSA-wrw7-89jp-8q8g` remains a bounded `tolerable_risk`: Tauri 2.11.5 resolves GTK 0.18.2 and `glib 0.18.5`; GTK requires `glib ^0.18`, while patched glib begins at 0.20. Junban has no direct `VariantStrIter` call, but transitive framework reachability cannot be disproven. Linux desktop is therefore affected-but-not-known-reachable, not fixed or unreachable.

All 17 remaining exact records and their upgrade triggers are in the JSON policy. The next scheduled review is 2026-08-23 and the policy expires 2026-10-12. Every Tauri update and any upstream patched path should trigger an earlier review. Do not extend dates without re-running the audit, checking current crate releases/dependency paths, and updating the evidence fields.
