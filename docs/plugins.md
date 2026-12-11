# Portable plugins

## Try a bundled plugin

1. Open **Settings → Extensions → Browse Community Plugins**. The bundled catalog works offline.
2. Choose **Pomodoro**, read what it does and install it. Installation leaves it off. You don't need to change Restricted Mode for a bundled plugin.
3. In Extensions, review the permissions. Approve them only if you're comfortable, then turn the plugin on. Use its timer commands and view.
4. Turn it off to stop it without removing its settings. To remove it and its plugin data, choose **Uninstall** and confirm.

A signature lets Junban check who signed a package and whether it changed. It does **not** prove the plugin is safe. To make your own, [give this prompt and guide to a coding assistant](plugin-authoring-for-ai.md). Try it on a disposable workspace first.

## Shipped offline references

Junban bundles a signature-verified JRI1 registry and three content-addressed JBP1 references. Browsing and installing these references requires no network access:

- [`pomodoro-rust`](../plugins/reference/pomodoro-rust/README.md): Rust settings, isolated KV, host clock, commands, and declarative view/status surfaces;
- [`automation-rust`](../plugins/reference/automation-rust/README.md): Rust event subscription and one deterministic existing task mutation with receipt replay;
- [`import-typescript`](../plugins/reference/import-typescript/README.md): TypeScript typed-list bindings and one bounded bulk-task command, with no runtime Node or WASI.

The bundled registry, packages, public keys, source manifests, components, and generated server include table are checked together by:

```sh
python3 scripts/check-phase7-plugin-artifacts.py
```

This checker is public-only and does not need a signing key.

## Install and operate a plugin

Bundled browsing and installed-plugin management are in **Settings → Extensions**. For an external package, follow the [operator review walkthrough](plugin-authoring-for-ai.md#6-review-and-install-an-external-plugin). Local package admission is an operator HTTP workflow for trusted tooling; it is not an automation, CLI, or MCP surface.

### Local package

1. Send the exact `.jbp` bytes as `application/octet-stream` to `POST /api/v1/plugins/packages/inspect` with operator authentication. Inspection does not install, trust, grant, or enable anything.
2. Review the returned plugin identity and version, publisher key fingerprint, package SHA-256, permission hash and scopes, compatibility, dependencies, and contributions.
3. Independently verify the publisher's raw public key. Make **two separate decisions**: explicitly allow community plugins by confirming the Restricted Mode change in Settings → Extensions, and trust that exact publisher with `PUT /api/v1/plugins/publishers/{key_id}` and its `public_key_base64`. Both are required before an external install. Stop if you do not want either change.
4. Send the same bytes to `POST /api/v1/plugins/packages/install` with a fresh `Idempotency-Key` and all exact preview confirmations: `expected_plugin_id`, `expected_version`, `expected_package_sha256`, `expected_publisher_key_id`, `expected_permission_hash`, and `expected_compatibility`. Changed bytes, signer, manifest, permissions, compatibility, or confirmation are rejected.
5. Installation is disabled by default. Review and save the exact grants before choosing to enable the plugin separately. Grant authority is bound to the exact package generation, signer, digest, and permission hash.

### Bundled registry

Open the offline browser, review an entry, and install its exact index-bound package. Bundled status requires the signed index entry and matching package ID, version, digest and signer. It applies to that artifact, not to other packages from the same publisher or plugins with the same display name. On a new profile you can install bundled Pomodoro, review its five grants and enable it without adding a trusted publisher or turning off Restricted Mode.

### Restricted Mode

Restricted Mode is on by default and allows only bundled extensions to be enabled. Turning it off requires the explicit safety confirmation in Settings. It permits community plugins to proceed through normal trust and grant review; it does not trust a publisher, grant a capability, or enable a plugin automatically. Turning Restricted Mode back on drains and disables community runtime authority.

### Dependencies, grants, settings, and contributions

- Dependencies activate dependency-first. Missing, incompatible, cyclic, or over-limit graphs fail closed. A dependency cannot be disabled while an enabled dependent needs it, and cannot be uninstalled while any installed dependent declares it.
- Replacing or revoking grants drains current work and advances the activation fence. Re-enable only after reviewing the newly confirmed authority.
- Settings are declared and typed by the package. The server validates setting keys, values, package generation, and plugin validation output before committing them.
- Commands, sidebar/view/status contributions, and actions are declarative and rendered by Junban. Plugins do not load React or arbitrary HTML/JavaScript into the page. Every render, command, and action carries the server-confirmed package generation, activation epoch, runtime session, and contribution identity; stale work is rejected.
- A command form uses the installed manifest's input names, types and required fields. Missing, mistyped or undeclared arguments are rejected before dispatch. A successful submission is not proof its effect succeeded: read the terminal outcome. Committed plugin-local KV changes notify the browser to refresh the affected contribution; this ephemeral notification is not a durable task event.
- Plugin callbacks receive only capabilities linked and granted by the server. Task queries/effects, KV, settings, logs, HTTPS, clock, and other host calls remain bounded typed authorities; guests do not receive SQLite, profile paths, operator credentials, or ambient filesystem/network access.
- The optional `host-completions@0.1.0` read uses `tasks:read` to return the exact total and one count per day for retained, currently completed tasks in the owner's civil calendar. It does not expose task IDs or text. The current week respects the saved week start. See the [weekly report example](plugin-authoring-for-ai.md#1-decide-what-the-plugin-can-do) for date bounds, completion semantics and failure behavior.

### Disable, retry, and uninstall

Disabling drains the plugin and removes its live contributions but preserves its package metadata, grants, settings, and KV. Retry starts a fresh activation attempt after a runtime failure.

Uninstall uses an accessible in-page confirmation. Dependents are checked first. A successful uninstall removes plugin metadata, grants, settings, KV, dependency locks, and contribution authority, then deletes only package/cache objects no longer referenced by another installed plugin. Cleanup failure may leave an inert orphan for bounded reconciliation; it cannot restore plugin authority.

## Backup, restore, and startup recovery

Complete backups include schema-v7 plugin metadata, inactive grants, settings, KV, dependency declarations, publisher trust, package generations, and cursors. They exclude JBP1 package files, disposable compiled caches, private signing material, and the profile-private cursor verifier key.

Restore drains and reaps the host, disables every restored plugin, advances activation epochs, marks packages `reverify_required`, and requires resync. It never replays pre-restore hooks and never starts a plugin host during cutover. Before an operator can explicitly enable a restored plugin, Junban re-reads and verifies the entire local JBP1 envelope. Missing or corrupt package objects remain quarantined. An unchanged, exactly reverified package may reuse its generation-bound inactive grant only after permissions are shown again; changed bytes, signer, or manifest require a new package generation and grant.

The core workspace and management API are available independently of optional guest startup. Plugin admission stays closed until Junban checks persisted metadata and package objects, fences stale work, and reconstructs verified desired state. Each new runtime instance activates independently of a prior instance's durable status. An outstanding retry wakes the supervisor at its scheduled time; it does not need an unrelated task mutation. Malformed durable authority still fails closed.

## HTTP operator boundary

All plugin routes are below `/api/v1/plugins` and are operator-only, including read, inspection, registry, trust, grant, setting, lifecycle, contribution, render, command, and action routes. An automation bearer is rejected with `403 operator_required` even when it has `read`, `write`, and `data` scopes. Plugin routes are intentionally absent from the frozen CLI/MCP automation catalog.

Mutations require an `Idempotency-Key` UUID and use Junban's normal receipt/event authority. Local package uploads use `application/octet-stream`, are streamed to private bounded staging, and are verified before atomic publication. The generated contract at [`../openapi/junban-v1.json`](../openapi/junban-v1.json) is the exact route and schema reference. Do not place a bearer, signing key, or private path in commands, screenshots, issue reports, or evidence.

## Authoring

Start with the [AI plugin-authoring guide and external starters](plugin-authoring-for-ai.md) for a new Rust or TypeScript plugin, from choosing permissions to testing a signed package on a disposable profile. The commands below are for the retained reference builds.

The author inputs are the public WIT under `crates/junban-plugin-sdk/wit/`, a component, and a versioned `plugin-source.json`. The Rust artifact tool is the only source-manifest-to-canonical-runtime-manifest and JBP1/JRI1 construction authority. Do not hand-maintain a runtime manifest or add derived `component_sha256` or `publisher.key_id` fields to the source manifest.

### Rust component path

Run native tests from the checkout root with the workspace toolchain. Build the Wasm guest with Rust 1.93.0, `wasm32-wasip2` and each package's lockfile:

```sh
rustup toolchain install 1.93.0 --profile minimal --target wasm32-wasip2

cargo test --manifest-path plugins/reference/pomodoro-rust/Cargo.toml --locked
cargo +1.93.0 build --manifest-path plugins/reference/pomodoro-rust/Cargo.toml \
  --locked --release --target wasm32-wasip2

cargo test --manifest-path plugins/reference/automation-rust/Cargo.toml --locked
cargo +1.93.0 build --manifest-path plugins/reference/automation-rust/Cargo.toml \
  --locked --release --target wasm32-wasip2
```

The reference READMEs document the exact retained artifact copy and reproducibility checks. A Rust guest may import only the frozen five-interface WASI baseline plus Junban interfaces justified by its manifest and runtime profile.

The guest export and the profile's WASI interfaces must match the published WIT exactly. For an imported Junban host interface, an optimizing compiler may omit unused members. Every member that remains must have the canonical name, signature and nominal type identity at the exact interface version; an unknown or altered member is not an extension point. Omitting a member does not change the manifest, grant or runtime-profile checks.

### TypeScript component path

The TypeScript reference uses exact Node.js 24.13.1, npm 11.18.0, TypeScript 6.0.3, JCO 1.26.1, and ComponentizeJS 0.22.0:

```sh
cd plugins/reference/import-typescript
npm ci
npm audit
npm run check
```

Use `npm run check` to verify the reference: it builds a fresh component and compares its interfaces without replacing the retained artifact. In this reference directory, `npm run build` writes tracked bindings, WASM and provenance; it does not update the signed package. Node, npm, JCO and ComponentizeJS are build tools only. Junban never launches them to inspect, install, enable or run a plugin. TypeScript components have zero WASI imports.

Use the current package lock for new builds. The signed reference was built with an older lock; compare a fresh build's interfaces, not its bytes. The [build-tool security notes](security.md#typescript-plugin-build-tools) identify the historical inputs. For a new plugin, start from the [author template](plugin-authoring-for-ai.md).

## Artifact tool

Build the permanent CLI with:

```sh
cargo build --locked --release -p junban-plugin-sdk \
  --features artifact-cli --bin junban-plugin-artifact
```

Use `target/release/junban-plugin-artifact` (append `.exe` on Windows) for public operations:

```sh
target/release/junban-plugin-artifact source-manifest check "$SOURCE_MANIFEST"
target/release/junban-plugin-artifact package verify \
  --source "$SOURCE_MANIFEST" --component "$COMPONENT" --package "$PACKAGE"
target/release/junban-plugin-artifact registry verify \
  --references plugins/reference \
  --metadata plugins/registry/registry-source.json \
  --root-public-key plugins/registry/root-public-key.bin \
  --publisher-public-key plugins/registry/publisher-public-key.bin \
  --index plugins/registry/index.jri \
  --packages plugins/registry/sha256 \
  --include-table crates/junban-server/src/bundled_registry_include.rs
target/release/junban-plugin-artifact registry include-table \
  --root-public-key plugins/registry/root-public-key.bin \
  --publisher-public-key plugins/registry/publisher-public-key.bin \
  --index plugins/registry/index.jri \
  --packages plugins/registry/sha256 \
  --output crates/junban-server/src/bundled_registry_include.rs --check
```

### Signing commands and key custody

Signing reads an external file containing exactly one raw 32-byte Ed25519 seed. It never accepts key bytes through arguments or environment variables and never overwrites outputs. On Unix, the seed must be a single-link, non-symlink regular file with an owner-read bit and no executable, special, group, or other permission bits; mode `0600` is the normal choice. The tool rejects keys beneath any Git checkout or path component such as `target`, evidence/dogfood output, and common package-manager caches/stores. Ceremony policy additionally forbids profiles, build roots, logs, CI, and release output even when a path would otherwise pass the tool's metadata checks.

For a single plugin, use the [package signing instructions](plugin-authoring-for-ai.md#4-pack-sign-and-verify) with a new output directory and a private seed outside any checkout. Package signing derives the runtime manifest and verifies the finished `.jbp`.

**Junban’s built-in catalog:** The release owner keeps the publisher and registry-root keys together in one passphrase-encrypted offline archive. Run [`resign.sh`](../scripts/plugin-signing/resign.sh) for routine updates. The publisher stays the same, so an operator can replace the installed package without uninstalling it and losing its settings. A changed package still requires new grants and explicit enablement.

Use [`rotate.sh`](../scripts/plugin-signing/rotate.sh) only for the first transition from one-time keys, or for key loss or suspected compromise. Rotation signs **all three** packages, even if only one component changed. After an app upgrade the old packages are no longer bundled in Restricted Mode, and Junban rejects in-place replacement by a different publisher. Warn users before release: uninstalling to accept the new publisher deletes plugin settings and stored data.

Windows public verification, component builds, product runtime, and the reference matrix are supported. Private signing intentionally fails closed on Windows because no reviewed owner-only DACL verifier exists in this tool. Perform a signing ceremony on a supported Unix host; this custody restriction does not reduce Windows runtime support.

The [owner procedure](rust-rewrite/evidence/phase-7-wave-5-protocol.md#current-maintainer-procedure) covers setup, verification and encrypted backups. Keep plaintext, encrypted backups and passphrases out of Git, profiles, CI and release artifacts.
