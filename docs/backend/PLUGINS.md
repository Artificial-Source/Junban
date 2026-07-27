# Plugin Subsystem

This document covers the internal plugin architecture in `src/plugins/`. It is for Junban contributors working on plugin discovery, loading, permissions, runtime cleanup, and the plugin-facing API surface.

For author-facing documentation, see:

- `docs/plugins/README.md`
- `docs/plugins/API.md`
- `docs/plugins/EXAMPLES.md`

## Goals

The plugin system is designed to support a few product goals at once:

- Keep the app extensible without turning every feature into core code
- Preserve explicit permission boundaries
- Keep the API usable for both human authors and code generation tools
- Let plugins extend commands, UI, settings, and AI safely

## High-Level Flow

```text
Plugin discovery -> manifest validation -> approval/permission check -> API creation -> module load -> plugin instance -> onLoad -> active runtime

module load:
  built-in plugin   -> trusted dynamic import()
  community plugin  -> vm sandbox execute() with local-only module linker
```

On unload, the system should reverse plugin-owned registrations and detach listeners cleanly.

## Layout

```text
src/plugins/
  api.ts                Permission-gated plugin API factory
  command-registry.ts   Plugin command registry
  compatibility.ts      Manifest/app/API/dependency compatibility checks
  installer.ts          Download/install/uninstall helpers
  lifecycle.ts          Base Plugin class
  loader.ts             Discovery and activation flow
  network-policy.ts     Shared outbound URL validation for runtime/install
  package-integrity.ts  Shared SHA-256 package digest contract
  registry.ts           Community plugin registry client
  route-policy.ts       Shared route-level policy/permission helpers
  sandbox.ts            Sandbox hook point
  settings.ts           Per-plugin settings manager
  timeblocking-rpc.ts   Shared first-party timeblocking RPC execution
  timeblocking-rpc-validation.ts Shared RPC input validation for timeblocking routes
  types.ts              Manifest, settings, and permission schemas
  ui-registry.ts        Plugin panels, views, status items
  builtin/              Built-in extensions bundled with the app
```

## Manifest And Permissions

`src/plugins/types.ts` defines the plugin manifest schema, plugin setting definitions, and the recognized permission list.

Current permission groups cover:

- task access
- project access
- tag access
- UI registration
- commands
- plugin storage/settings
- network access
- AI provider and tool registration

The exact permission list is defined in `VALID_PERMISSIONS` and should be treated as the source of truth.

## Loader

`src/plugins/loader.ts` is the main orchestration layer.

It is responsible for:

- discovering plugin directories
- validating `manifest.json`
- distinguishing built-in vs community plugins
- enforcing activation and approval rules
- creating the plugin API instance
- loading the plugin module
- calling lifecycle hooks with timeouts (task hooks are only wired when `task:read` is granted)
- cleaning up commands, UI, providers, tools, and event listeners on failure or unload

### Built-in vs community contributor checklist

Before changing plugin loading or runtime code, decide which path you are touching:

| Concern          | Built-in plugin path               | Community plugin path                                |
| ---------------- | ---------------------------------- | ---------------------------------------------------- |
| Runtime loader   | Host loader / native import path   | `sandbox.ts` VM execution                            |
| Module freshness | Temp staged copy per load          | Fresh sandbox/module cache per load                  |
| UI strategy      | React/text/structured all possible | Prefer text/structured                               |
| Policy gates     | Activation/toggle rules            | Activation, approval, and community enablement rules |
| Common risk      | Stale native module cache          | Sandbox escape / unsupported module syntax           |

Any change in loader behavior should be reviewed against both columns.

### Compatibility enforcement policy

Compatibility checks are enforced as **hard rejections** (not warnings) in discovery/install paths and as hard load failures for dependency resolution:

- `minJunbanVersion` must be valid semver (`x.y.z`) and must be `<=` the running Junban app version.
- `targetApiVersion` (when provided) must be valid semver and must match the current Plugin API **major** version.
- Plugins with incompatible manifest versions are skipped during `discover()` / `discoverBuiltin()` / `discoverOne()`.
- Installer rejects archives whose manifest is version-incompatible (and also rejects manifest ID mismatch vs requested install ID).
- Declared plugin dependencies are enforced at load time:
  - dependency plugin ID must be valid and discovered
  - dependency version must satisfy the declared constraint (`x.y.z`, `^`, `~`, `<`, `<=`, `>`, `>=`, `=`)
  - dependency must be loadable/active before the dependent plugin can load
  - circular dependency chains are rejected

### Plugin ID collision policy

Plugin IDs are unique across the full loader map (built-in + community).

- Built-in plugins take precedence over community plugins for the same ID, regardless of whether `discover()` or `discoverBuiltin()` ran first.
- If a community plugin is already registered and a built-in with the same ID is discovered later, the built-in replaces it in loader state.
- If discovery finds the same ID from a different path/source (without built-in precedence), the new plugin is rejected.
- Existing loader state is preserved (no silent overwrite of enabled/instance/runtime state).
- `discoverOne()` requires `manifest.id` to exactly match the requested/directory `pluginId`; mismatches are rejected.
- `discoverOne()` follows the same collision rules, so install-time discovery cannot shadow an existing plugin.

In normal startup (`discoverBuiltin()` before community `discover()`), this also prevents community plugins from shadowing built-in extensions.

### Built-in vs community plugins

The loader treats built-in and community plugins differently:

- Community plugins are affected by the community-plugin enablement setting and permission approval flow.
- Built-in extensions are trusted from a manifest perspective but still remain explicitly activated by the user.
- Web/direct-services bootstrap now mirrors that activation model: built-ins are surfaced in plugin metadata immediately, but their commands, views, status items, and hooks are only loaded after a stored approval exists.
- Built-in extensions loaded via native `import()` are staged into a fresh source-root-shaped directory per load. Preserving `plugins/builtin/...` beneath the copied source root keeps shared relative imports such as `../../lifecycle.js` resolvable while giving entry and dependency modules fresh URLs. The stage remains beneath the project root so normal package resolution still reaches the project `node_modules`.
- **CLI packaging** (`pnpm build:cli` / `junban-cli.tgz`) includes only first-party built-in plugins whose manifest declares the exact permission `ai:tools` (currently timeblocking). Those packages land under `dist-node/plugins/builtin/<id>/` as Node 22 ESM. Other built-ins remain desktop/web concerns and are not implied by the CLI tarball.
- Plugin-contributed AI tools stay **dynamic and exact-call only** on the CLI: `junban tools` may list them after activation/permissions with `origin: "plugin"`, raw `source` equal to the plugin ID, `command: null`, and `commandUnavailableReason: "dynamic-plugin-tool"`; filter by `origin`, not `source !== "builtin"`, because `builtin` remains a compatible plugin ID. Invoke them solely via `junban tool call <pluginId>__<localName>`. MCP exposes the same scoped names through ordinary `tools/call` after plugin load. See [CLI.md](CLI.md) and [MCP.md](MCP.md).
- Community plugins execute in a fresh sandbox per load; sandbox module cache is scoped to that sandbox and is destroyed on unload.

This distinction matters when modifying loader behavior.

### Approval model

Permissions are not simply whatever the manifest requests.

For community plugins, the effective permissions are the intersection of:

- requested permissions from the manifest
- approved permissions stored by the app

If a plugin has never been approved and requests permissions, it stays pending instead of loading.

Approval and activation are transactional from the caller's perspective. `approveAndLoad()` restores the exact prior permission value (including no approval) if module loading or `onLoad()` fails, then rethrows the original activation error. Changing an active plugin's approval unloads and reloads it so the running API always matches the authoritative permission generation.

### Lifecycle transition model

Native/community loading and browser built-in loading use the same per-plugin transition rules:

- Observable states are `inactive`, `loading`, `active`, `unloading`, `failed`, `removed`, and `disposed`.
- Identical contiguous retries (for example, two concurrent approvals with the same permission list) join one promise and receive the same result or error.
- Different requests execute in arrival order. An intervening request is an ordering boundary, so `load -> unload -> load` performs a new final activation rather than joining the first load.
- A revoke, unload, permission change, uninstall, or runtime disposal immediately invalidates normal activation capabilities. A late `onLoad()` continuation and stale event callback cannot register commands, UI, event listeners, AI providers, or tools.
- While the host is actively invoking `onUnload()`, the same API exposes only an explicit cleanup capability: existing listeners may be removed with `events.off()`, and plugins that hold the corresponding `storage` or `settings` permission may persist final state with `storage.set()`, `storage.delete()`, or `settings.set()` through storage quiescence. Alternate writers are omitted for denied capabilities and recheck permission before every operation. It is not a general mutation or permission bypass. Reads, new registrations, task/project/tag writes, network calls, and late use after the hook remain blocked. Node and browser loaders use the same guard.
- `onLoad()` failures reject the load/approval and leave the state `failed`; host registrations and runtime resources are cleaned once. `onUnload()` failures are logged, but unload still performs host cleanup and resolves in `inactive`.
- Uninstall is loader-owned: trust revocation, unload, filesystem removal, and the removal tombstone are one serialized transition. A filesystem failure leaves the plugin installed but inactive and revoked.
- Runtime shutdown preparation is joined and reversible: it synchronously blocks new lifecycle requests, snapshots the active plugin IDs, and invalidates activations from already-queued work. Accepted transitions drain, then the host detects and unloads any activation that committed at the shutdown boundary before preparation completes. Joined cancellation reloads exactly the original snapshot while ordinary mutations and lifecycle requests remain quiesced. A host-only reactivation facet permits only permission-authorized `onLoad()` storage/settings writes and expires when that hook settles. Normal acceptance resumes only after every snapshot plugin is active; failures are aggregated, remain quiesced, and retain the snapshot so cancellation can be retried. Runtime disposal closes the coordinator only after successful preparation.

Permission decision generations remain independent from runtime generations. The latest accepted permission request controls rollback, so an older failed activation cannot restore trust over a newer revoke, approval, uninstall, or same-ID reinstall.

## Lifecycle Base Class

`src/plugins/lifecycle.ts` provides the base `Plugin` class that plugin implementations extend.

The loader injects:

- `app` for the plugin-facing API
- `settings` for plugin settings access

The two main lifecycle hooks are:

- `onLoad()`
- `onUnload()`

Contributors working on lifecycle behavior should preserve the rule that plugins must be able to clean up after themselves without leaving orphaned listeners or registrations.

## Plugin API Surface

`src/plugins/api.ts` builds a permission-gated API object per plugin.

Design properties:

- API methods are always present
- Missing permissions produce clear runtime errors
- plugin authors do not have to optional-chain every namespace
- AI, UI, data, and command extensions all flow through one explicit surface
- task/project/tag writes are validated against the same runtime schemas as core/API inputs before reaching services
- stable v2 task results remain resource-shaped: update/complete strip internal undo deltas and delete maps the internal receipt's task count to `boolean`

Major namespaces include:

- `tasks`
- `projects`
- `tags`
- `commands`
- `ui`
- `storage`
- `network`
- `events`
- `ai`
- `settings`

AI registration behavior:

- `ai.registerProvider()` prefixes provider names with `<pluginId>:` to avoid provider-name collisions.
- `ai.registerTool()` scopes tool names to `<pluginId>__<toolName>` to avoid collisions with built-ins and other plugins while preserving readable local tool names in plugin code.

The plugin API version and stability metadata are also defined here.

Route-layer policy and validation that must stay consistent across Hono and Vite surfaces is intentionally shared in:

- `route-policy.ts` for community-plugin gating, settings permission checks, and approval payload validation
- `timeblocking-rpc.ts` and `timeblocking-rpc-validation.ts` for the first-party timeblocking RPC bridge and its payload/argument validation

There is a third surface to remember: frontend direct-services mode in `src/ui/api/plugins.ts`. Built-in plugin manifest-derived policy is mirrored there for desktop mode, and drift is guarded by `tests/ui/api/plugins.policy-sync.test.ts`.

`network.fetch()` is additionally guarded by a shared outbound URL policy (`src/plugins/network-policy.ts`):

- only `http:` / `https:` schemes are allowed
- local/internal targets are blocked (`localhost`, `127.0.0.0/8`, `::1`, private/link-local ranges, IPv4-mapped IPv6 private/loopback forms, `.local`, `.internal`, `.localhost`)
- DNS results are resolved and checked before a request is issued; Node runtime requests are pinned to one of the validated addresses to reduce DNS-rebinding risk
- redirect responses are blocked (no automatic redirect-follow)
- blocked calls throw clear runtime errors before issuing a request

## Settings

`src/plugins/settings.ts` manages per-plugin settings and storage-backed values.

Responsibilities:

- load persisted values
- expose plugin-scoped reads and writes
- enforce the `settings` permission for plugin settings access
- validate writes against manifest-defined setting IDs/types/constraints
- fall back to manifest-defined defaults where appropriate
- persist updates through the shared storage layer

This manager supports both plugin settings UX and plugin key-value storage behavior.

Implementation notes:

- settings writes and storage writes use separate manager entry points so manifest validation cannot be bypassed accidentally
- every write/delete builds a candidate snapshot, persists it through the normal or unload-reserved storage capability, and only then replaces the in-memory cache; rejected writes leave both cache and persisted settings unchanged

Frontend direct-services mode mirrors these rules and now fails explicitly for unsupported plugin-management actions instead of silently no-oping.

## Command Registry

`src/plugins/command-registry.ts` stores plugin-provided commands.

It exists so commands can be:

- registered without directly coupling to the UI layer
- executed programmatically
- awaited when callbacks return `Promise<void>`, with rejections propagated to the invoking adapter
- kept under the activation-generation guard until async completion, so stale commands cannot report success
- cleaned up per plugin on unload

Hono, Vite inline, and frontend direct-services execution all await the registry promise. The HTTP adapters expose a command only at `POST /plugins/commands/:id` (or `/api/plugins/commands/:id`) with exactly one encoded ID segment; extra literal slash segments fall through instead of aliasing the final segment. Callback failures use the canonical masked operation-error envelope.

## UI Registry

`src/plugins/ui-registry.ts` stores plugin-provided UI extensions.

Current extension categories include:

- sidebar panels
- custom views
- status bar items

UI registration IDs are normalized to plugin-scoped IDs (`<pluginId>:<localId>`) by the registry. This prevents cross-plugin ID collisions from silently overwriting panels, views, or status items.

The UI registry gives the frontend a stable way to discover plugin-owned UI without the loader or plugin instances leaking directly into React code.

## Registry And Installation

Two files support community plugin distribution:

- `registry.ts` for reading/searching the plugin registry metadata
- `installer.ts` for downloading and installing plugin archives

`sources.json` is the curated local registry seed. Schema version is exactly `2`; a valid v2 registry may contain an empty `plugins` array. Missing, malformed, wrong-version, failed-remote, and unsuccessful-remote-response registries raise a typed credential-safe registry error instead of being represented as a successful empty store. Hono and Vite map that failure to the same `503` JSON contract, and the plugin browser displays it.

Install/download URLs are validated with the same shared outbound URL policy used by plugin runtime networking. For installs, HTTPS is required, local/internal destinations are rejected after DNS resolution, Node downloads are pinned to a validated address, and redirect responses are blocked. Remote operator-configured registries use that host policy directly (they do not require a plugin permission): HTTPS and public DNS/IP destinations are required, redirects are rejected, requests time out after 5 seconds, and the JSON response is streamed through a 512 KiB ceiling before parsing. Local registry file paths continue to work. Log and support representations of URLs remove userinfo, query parameters, and fragments so signed URLs and API-key query values are not persisted.

Registry schema version 2 requires top-level `"version": 2` and every entry with a `downloadUrl` to include a 64-hex-character `sha256` value. Pre-v2 registry documents are rejected rather than partially loaded. Direct `POST /api/plugins/install` clients must likewise send `sha256`; the installer validates its format, hashes the response while enforcing the configured `PLUGIN_MAX_SIZE_MB` compressed limit (10 MiB by default), and uses a timing-safe digest comparison before extraction. Code that constructs `PluginInstaller` directly without the application runtime override retains its lower-level 50 MiB compressed fallback. A mismatch never publishes or replaces a plugin.

Archive processing uses a read-only validation pass before creating the extraction directory. A streaming 300 MiB ceiling covers the complete decompressed tar representation—including headers, PAX/GNU metadata records, padding, and file payloads—so hidden metadata cannot bypass the surfaced-entry limits. Only regular files and directories are supported; symlinks, hard links, devices, FIFOs, absolute/traversal paths, duplicate paths, and other surfaced entry types are rejected. Production limits remain 2,048 surfaced entries, 20 path components, 25 MiB per file entry, and 250 MiB total expanded file payload. A validated plugin is published with a same-filesystem staging-directory rename, staging/root failures are returned through `InstallResult`, and staging is cleaned on every result.

Both the Hono server routes and the Vite dev middleware use the same shared policy helpers so plugin approval, toggle, settings, install, and timeblocking RPC behavior stay aligned across dev and production paths. Failed installs return `{ success: false, error, code }` with a non-200 status: invalid requests use 400, conflicts 409, archive limits 413, digest/archive/manifest/compatibility failures 422, download failures 502, and host filesystem failures 500. Public errors omit local filesystem paths and upstream URL credentials.

The expected digest is external registry/API metadata rather than a field inside the downloaded archive's own `manifest.json`; an archive cannot securely attest to its own package digest. SHA-256 catches corruption or substitution relative to the supplied metadata, but it does not authenticate a publisher. Detached signatures, publisher identity/provenance, key rotation/revocation, transparency, and independent review remain future trust layers.

## Sandbox

`src/plugins/sandbox.ts` provides a restricted runtime for **community** plugins. It is not an OS-level isolation boundary for hostile code.

Current behavior:

- Community plugins execute in a dedicated `vm` context.
- The sandbox global object is restricted and does not expose `process`, `global`, or host process globals directly.
- Community plugins cannot import `node:` built-ins or bare package specifiers.
- ESM `import` / dynamic `import()` are blocked in the community sandbox.
- `import.meta` is explicitly rejected in the community sandbox with a clear error.
- Community plugins may only load relative local files via `require()` and must stay inside their own plugin directory.
- Community plugins must use JavaScript module files (`.js`, `.mjs`, `.cjs`) at runtime.
- Sandbox source preflight blocks real `import` syntax while ignoring comment/string text (to avoid false positives).
- Sandbox `destroy()` clears tracked `setTimeout`/`setInterval` handles to reduce post-unload execution.

Built-in extensions remain trusted and use the host loader path.

Permission checks in `createPluginAPI()` are still required. The restricted VM path reduces accidental access, but it is not a replacement for capability gating or trusted-source review.

### Sandbox mechanics that matter when editing it

The sandbox does more than run code in a VM:

1. It preflights source to reject unsupported module syntax such as real `import` usage while ignoring comment/string false positives.
2. It resolves only relative local files and validates real paths so plugins cannot escape their own directory via symlinks or traversal.
3. It tracks timers and intervals so `destroy()` can shut them down on unload/failure.
4. It keeps a sandbox-local module cache so community plugin reloads start from a clean runtime.

## Runtime Cleanup

Plugin cleanup is a first-class requirement, not a nice-to-have.

When a plugin unloads or fails during load, the system should clean up:

- command registrations
- UI registrations
- AI provider registrations
- AI tool registrations
- event listeners tracked by the loader

This is one of the most important invariants in the subsystem. The loader enters the narrow unload API phase only for the `onUnload()` call, invalidates it immediately afterward, and then performs deterministic host cleanup even if the hook throws or times out. Community sandbox timers are also destroyed; trusted built-ins remain responsible for clearing host timers/resources in `onUnload()`.

When adding a new plugin-owned registration surface, update unload and load-failure cleanup in the same change and add a regression test for it.

## Design Constraints

When working on the plugin system:

1. Preserve explicit permission checks.
2. Keep the plugin API understandable and stable.
3. Distinguish clearly between built-in and community plugin behavior.
4. Treat cleanup on unload and load failure as mandatory.
5. Keep author-facing docs in sync with internal API changes.
6. Avoid over-claiming sandbox guarantees.

## Related Docs

- `docs/plugins/API.md`
- `docs/plugins/EXAMPLES.md`
- `docs/backend/AI.md`
- `docs/frontend/VIEWS.md`
- `docs/guides/ARCHITECTURE.md`

## 9+ remediation notes

- Community plugins remain disabled by default. Enabling community plugins is a trusted-code mode, not a claim that Node `vm` isolates hostile code. Users enable it from Settings > Plugins, which sets `community_plugins_enabled=true` through the dedicated plugin API.
- Community plugin mode is changed only through the dedicated plugin API (`POST /api/plugins/community-mode`); the generic settings API does not write `community_plugins_enabled`. Plugin install (`POST /api/plugins/install`), community-plugin enablement/toggle, and community-plugin permission approval (`POST /api/plugins/:id/permissions/approve`) require `localConfirmation: "trusted-local-plugin"` in addition to API authentication. The marker is an acknowledgement workflow guardrail, not a security boundary if the local API token is compromised. Built-in extensions are still governed by their built-in activation and permission flow.
- The current plugin runtime withholds accidental access to host APIs and DNS-pins policy-approved runtime/install fetches, but process/OS isolation, artifact signatures, publisher provenance, and independent review remain future requirements before Junban can safely host untrusted community plugins.
