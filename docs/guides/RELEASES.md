# Releases & Updates

This guide describes how ASF Junban desktop releases, in-app updates, changelog entries, and local data storage work today.

## What Ships to Users

- Desktop installers are published on the GitHub Releases page.
- The packaged desktop app display name is `Junban`; existing local data remains under the historical `AppData/ASF Junban/junban.db` path.
- A CLI tarball named `junban-cli.tgz` is published on the same release for terminal-only installs.
- Tauri update metadata is served from `releases/latest/download/latest.json`.
- The desktop app checks that metadata from `Settings -> About`.
- When an update is available, the app can download, install, and relaunch itself on supported install channels.
- On Linux, in-app updates are intended for the AppImage install path. `.deb` and `.rpm` package-manager installs should be updated manually from GitHub Releases or the package manager and may require admin privileges.
- Release builds merge `src-tauri/tauri.release.conf.json` to generate updater artifacts; local `pnpm tauri:build` does not require updater signing keys, and private updater keys must never be committed under `src-tauri/keys/`.
- The release workflow now fails if package metadata still uses pre-Junban branding, if any advertised platform installer, updater metadata, or `junban-cli.tgz` is missing from the draft release, or if `latest.json` lacks a required updater platform entry.
- Apple Developer signing/notarization is currently disabled for macOS releases; DMGs are intended for local/self use and may show Gatekeeper warnings.

## Where User Data Lives

### Desktop App

- Primary database path: `AppData/ASF Junban/junban.db`
- This is the SQLite database used by packaged Tauri installs.
- The app creates the directory automatically on first run.

### Development / Server Mode

- Repo-run dev commands use `JUNBAN_PROFILE=dev` automatically.
- Default dev database path: `./data/dev/junban.db`
- Override with `DB_PATH` in `.env`
- If no profile is set, the fallback daily path remains `./data/junban.db`

### Markdown Storage Mode

- Optional alternative backend controlled by `STORAGE_MODE=markdown`
- Daily default markdown path: `./tasks/`
- Dev-profile default markdown path: `./tasks/dev/`
- Switching backends does not migrate data automatically; use export/import when changing modes.

## Changelog Source of Truth

- `CHANGELOG.md` is the internal and public source of truth.
- Entries are versioned using Keep a Changelog sections.
- GitHub release notes should match the relevant version section from `CHANGELOG.md`.

## Release Flow

1. Merge day-to-day work into `developer` until the release candidate is stable.
2. Update versions with `pnpm release:prepare <version>` and move the relevant items from `Unreleased` into a new version section in `CHANGELOG.md`.
3. Open a release-prep PR into `developer`, or commit directly to `developer` for maintainer-owned release prep.
4. Tag the merged `developer` commit as `v<version>`.
5. Push the tag so GitHub Actions builds installers, updater metadata, and the CLI tarball.
6. Let the release workflow verify the tagged commit with `pnpm check:ci` after installing Playwright Chromium/deps, then verify branding metadata and uploaded draft assets.
7. Review the draft GitHub release before publishing.

## Branch Roles

- `developer` is the default, integration, and release branch.
- Feature, fix, docs, and dependency work should happen on short-lived branches opened as pull requests into `developer`.
- The repository does not maintain a separate `main` branch.
- The release workflow fails if a `v*` tag does not point to a commit in `developer` history.

## CI/CD Flow

- `CI` runs on pushes to `developer`, on pull requests targeting `developer`, and on manual dispatch.
- The base quality gate is `Lint, Format, Docs, Typecheck & Unit Tests`, which installs from the lockfile, runs production and full `pnpm audit`, then runs `pnpm check`.
- CI also runs separate coverage, Playwright smoke E2E, Playwright performance-budget, Rust advisory audit, and web build jobs; Playwright jobs install Chromium with `pnpm exec playwright install --with-deps chromium` first.
- The Playwright smoke gate is intentionally small (`inbox`, `today`, `closure-smoke`); the full `pnpm test:e2e` suite is reserved for local/pre-release or future nightly coverage. Shared E2E setup freezes browser time to a fixed mid-month date so date-sensitive smoke and full specs use deterministic “today” semantics.
- `Build Web App` runs after the quality and coverage gates to catch production build breaks before merge and to satisfy the branch-protection `Build Web App` status context.
- Dependabot tracks pnpm-managed JavaScript packages, GitHub Actions, and Cargo updates on a weekly schedule.
- `Release` can run from a pushed tag or manual dispatch, but it only proceeds when the tag resolves to a commit already present on `developer`.
- `Release` uses the same aggregate JavaScript gate as high-risk local verification: `pnpm check:ci`. That means release verification runs `pnpm check`, coverage, Playwright smoke E2E, production and full JavaScript audits at `--audit-level low`, and the web build before any draft release assets are published.
- The low-level JavaScript audits are intentionally blocking in CI and release verification. Treat a low-severity advisory as release-blocking until it is fixed, overridden through package-manager policy with maintainer rationale, or explicitly accepted in release notes.
- After `check:ci`, `Release` verifies package metadata still says `Junban`, builds and smoke-tests `junban-cli.tgz`, and confirms the draft release includes each advertised installer, updater metadata for every supported update platform, and the CLI tarball before publishing.
- macOS release jobs do not currently require Apple Developer credentials. Re-enable signing/notarization before public distribution beyond local/self use.

## Current Limits

- Update checks are desktop-only.
- Release notes shown in-app depend on the updater metadata / release body.
- We do not yet publish checksums or detached verification steps in the README.
- Linux package-manager based installs are not yet supported as an in-app update channel; use the AppImage path for in-app updates.

## Alpha Checklist

- Confirm desktop install works on each target OS.
- Create, edit, complete, delete, and export real tasks using the packaged app.
- Verify data still exists after restart.
- Test one release-to-release in-app update on a real install.
- Review `CHANGELOG.md` before every tagged release.

## 9+ remediation notes

- Normal CI now includes lint, format, docs, typecheck, Vitest, coverage thresholds, Playwright smoke tests, npm audits, and a Rust advisory audit for `src-tauri`.
- Release integrity work should continue to publish checksums/SBOM/provenance for desktop and CLI artifacts. Until detached signatures and publisher provenance are in place, release notes must not overstate artifact authenticity beyond the workflow's generated checks.
