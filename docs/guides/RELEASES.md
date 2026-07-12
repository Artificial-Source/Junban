# Releases & Updates

This guide is the operator and user verification contract for Junban desktop and CLI releases.

## What Ships

A release advertises all of the following as one verified set:

- Linux AppImage, Debian, and RPM packages
- macOS Apple Silicon and Intel DMGs
- Windows MSI and NSIS installers
- Tauri updater archives, detached Tauri updater signatures, and `latest.json`
- `junban-cli.tgz`
- `junban.spdx.json`, an SPDX dependency inventory generated from the pnpm and Cargo lockfiles
- `SHA256SUMS`, covering every other uploaded asset exactly once
- GitHub artifact attestations when the repository/plan is eligible

The packaged desktop app display name is `Junban`. Tauri update metadata remains at `releases/latest/download/latest.json`; updater signatures and the public key in `src-tauri/tauri.conf.json` remain mandatory regardless of OS code-signing status.

## Publication Is Not Triggered by a Tag Alone

The release workflow deliberately separates authority:

1. A `vX.Y.Z` tag on `developer` runs verification and builds desktop/CLI artifacts in jobs with only `contents: read`.
2. Build jobs upload short-lived workflow artifacts; they cannot create or publish a GitHub Release.
3. `Assemble, Inventory, Checksum & Attest` merges artifacts, generates the SPDX SBOM and updater metadata, validates signatures/presence, writes deterministic `SHA256SUMS`, and requests GitHub provenance attestations.
4. `Stage Verified Draft Release` is the first job with `contents: write`. It creates or updates a **draft**, uploads only the verified set, downloads it again, and verifies it byte-for-byte.
5. A tag-triggered run stops there. It cannot publish.
6. A maintainer reviews the draft, manually starts `Release` with `workflow_dispatch` and the existing tag, then approves the `production-release` Environment. Immediately after approval, the workflow downloads and re-verifies the draft before changing `draft` to `false`.

Do not use `pnpm release:tag` as an assumption of publication. It only creates/pushes the tag; publication requires the separate dispatch and approval.

## Required GitHub Environment Protection

Before enabling public releases, create **Settings -> Environments -> New environment -> `production-release`** and configure:

- at least one required reviewer who did not produce the release candidate;
- **Prevent self-review**;
- deployment branch/tag policy restricted to protected `v*` tags from `developer`;
- no administrator bypass for release publication (where the repository plan exposes this control).

Treat absence of these protections as a release blocker. GitHub can create an unprotected environment from workflow YAML, so repository administrators must configure and periodically audit the protection externally. The additional `workflow_dispatch` condition ensures a pushed tag still cannot publish even if environment protection is accidentally absent.

## User Verification

Download the assets into one directory and verify checksums:

```bash
sha256sum --check SHA256SUMS
```

On macOS, use `shasum -a 256 -c SHA256SUMS` if GNU `sha256sum` is unavailable. `SHA256SUMS` is generated from byte content with C/bytewise filename ordering and the conventional two-space separator.

Verify GitHub provenance for an executable/package (replace the path as needed):

```bash
gh attestation verify Junban_*.AppImage \
  --repo Artificial-Source/Junban \
  --signer-workflow Artificial-Source/Junban/.github/workflows/release.yml
```

Repeat for the CLI tarball or platform installer being consumed. An attestation links bytes to a GitHub workflow and commit; it is not a claim that the software is vulnerability-free. The workflow is configured with `id-token: write` and `attestations: write` only in the assembly job and uses a commit-pinned attestation action.

GitHub artifact attestations are available for public repositories and for private/internal repositories only on eligible GitHub plans/configurations. The checked-in workflow configures the feature but is **not proof that an attestation exists** until a real release run succeeds and `gh attestation verify` passes. If the repository is private, confirm the organization plan permits attestations and enables Actions/OIDC before activation. The assembly job fails, rather than silently claiming provenance, when GitHub will not issue the attestation.

Inspect `junban.spdx.json` with any SPDX 2.x consumer. The release gate requires both npm and Cargo package URLs so the web/CLI and Rust desktop dependency surfaces cannot silently disappear from the inventory.

## OS Code-Signing Status and Activation

Tauri updater signing is separate from Authenticode and Apple Developer ID. `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are always required for release builds. Updater archives without matching `.sig` files and complete `latest.json` entries cannot be staged.

Until the activation flags below are set, release notes explicitly label Windows and macOS channels **UNSIGNED**. Users should expect SmartScreen or Gatekeeper warnings. Never describe those channels as signed merely because updater signatures, checksums, or attestations exist.

### Windows Authenticode

Create these GitHub Actions secrets:

- `WINDOWS_CERTIFICATE`: base64-encoded PFX bytes
- `WINDOWS_CERTIFICATE_PASSWORD`: PFX export password
- `WINDOWS_CERTIFICATE_THUMBPRINT`: expected certificate thumbprint without ambiguity
- `WINDOWS_TIMESTAMP_URL`: CA-provided RFC 3161/Authenticode timestamp URL

Then set repository variable `WINDOWS_SIGNING_ENABLED=true`. The workflow imports the PFX into `Cert:\CurrentUser\My`, generates the ephemeral Tauri config values `certificateThumbprint`, `digestAlgorithm: sha256`, and `timestampUrl`, and verifies every MSI/EXE with PowerShell `Get-AuthenticodeSignature`. It checks both `Status == Valid` and signer thumbprint before upload.

Activation test path:

1. Run a non-public release candidate from an existing test tag.
2. Confirm logs contain successful Tauri/SignTool signing.
3. Confirm the workflow Authenticode verification step passes for MSI and NSIS EXE.
4. On a clean Windows VM, run `Get-AuthenticodeSignature <installer>` and inspect the certificate chain/timestamp.
5. Only then approve the draft.

### Apple Developer ID and Notarization

Create these GitHub Actions secrets:

- `APPLE_CERTIFICATE`: base64-encoded Developer ID Application `.p12`
- `APPLE_CERTIFICATE_PASSWORD`: `.p12` export password
- `APPLE_SIGNING_IDENTITY`: exact `Developer ID Application: ...` identity
- `APPLE_API_ISSUER`: App Store Connect API issuer UUID
- `APPLE_API_KEY`: App Store Connect API key ID
- `APPLE_API_PRIVATE_KEY`: full downloaded `AuthKey_<KEY>.p8` content

Then set repository variable `APPLE_SIGNING_ENABLED=true`. The workflow writes the API key to a mode-0600 temporary path exposed as `APPLE_API_KEY_PATH`; Tauri imports the certificate, signs, submits for notarization, and staples. Before upload, each DMG must pass:

```bash
codesign --verify --strict --verbose=2 <artifact.dmg>
spctl --assess --type open --context context:primary-signature --verbose=2 <artifact.dmg>
xcrun stapler validate <artifact.dmg>
```

Activation test path:

1. Confirm the certificate is a **Developer ID Application** certificate for distribution outside the App Store.
2. Run both architecture builds with a non-public release candidate.
3. Confirm Tauri notarization and stapling complete and all three checks above pass.
4. Open each DMG on a clean Intel/Apple Silicon Mac and confirm Gatekeeper acceptance.
5. Only then approve the draft.

Secrets are available only to desktop builder jobs. Draft staging/publication jobs do not receive signing credentials.

## Release Preparation

1. Merge release work into `developer`.
2. Run `pnpm release:prepare <version>` and update `CHANGELOG.md`.
3. Run `pnpm check:ci`, `pnpm rust:audit`, and `cargo check --locked` in `src-tauri` where platform dependencies are available.
4. Merge the release-prep commit to `developer`.
5. Create and push the annotated `v<version>` tag.
6. Inspect the tag-triggered workflow and draft. Verify `SHA256SUMS`, SBOM contents, updater signatures, signing labels, and attestations.
7. Manually dispatch `Release` for the same tag.
8. Approve `production-release` only after independent review.

The workflow rejects tags not in `developer` history, malformed tags, and tags whose version differs from `package.json`.

## CI and Supply-Chain Gates

- Every third-party workflow action is pinned to a reviewed 40-character commit SHA with a human-readable release comment. `pnpm workflow:check` fails mutable refs or non-exact Node/Rust/Syft/cargo-audit tool versions.
- Dependabot continues to propose GitHub Action updates, but maintainers must review the referenced release and replace both SHA and comment.
- JavaScript production and full audits at `--audit-level low` remain blocking.
- Rust uses `cargo-audit 0.22.2` and `src-tauri/audit-allowlist.json`. Vulnerabilities always block. Each informational warning must match advisory, crate, version, and category and include dependency path, impact, reachability, checked versions, upgrade trigger, owner, review date, and expiry. New/stale/expired warnings fail.
- `scripts/release-assets.mjs` rejects missing/duplicate/stale-branded assets, missing updater signatures/platforms, incomplete SPDX inventories, malformed checksum manifests, and post-checksum changes.

## Data Locations

Packaged desktop installs use `AppData/ASF Junban/junban.db` (the historical path is retained for compatibility). Repo development defaults to `./data/dev/junban.db`; Markdown mode defaults to `./tasks/dev/` under the dev profile. Switching storage backends does not migrate data automatically.

## Platform Notes

- In-app updates are desktop-only.
- Linux in-app updates target AppImage. Debian/RPM installs should be updated manually through their package path.
- Release notes shown in-app come from `latest.json`/the release body.
- Real-device install and release-to-release updater tests remain required before broad distribution.
