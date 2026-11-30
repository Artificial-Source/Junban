# Make a Junban plugin with an AI assistant

You do not have to program. Give your coding assistant the prompt below and a checkout of the Junban version you run. A plugin is a signed `.jbp` file containing a WebAssembly component and a manifest. Junban runs it outside the main process, grants only the declared permissions you approve, and renders its UI. **A signature identifies the signer and protects the bytes; it does not make the plugin safe.** Ask the assistant to test with fake tasks on a fresh profile first.

## Copy-paste prompt

> Make me a Junban plugin that **[describe what you want in plain language]**. Follow Junban’s `docs/plugin-authoring-for-ai.md` using the starter with the fewest permissions. Tell me what it will read, write, and show, and which dates, time zones, history, or user actions it can and cannot cover. If the exact request isn't possible, offer the closest honest version and label its limits in the plugin; don't guess or substitute data. Keep the code in a new directory. Use the locked tools, check the component imports, then sign with a throwaway key, verify, install, grant, enable and test the `.jbp` on a new disposable profile. Show me a test with an expected result and one case that must not count or appear. Tell me how to use, disable and uninstall it and what to review before trusting it on my real profile. Don't access or change my real profile, request or print private keys or tokens, edit SQLite, or grant network or task/project/tag writes unless I explicitly ask.

## 1. Decide what the plugin can do

| User need | Use | What it returns |
| --- | --- | --- |
| Show a preview, report, or badge | Sidebar `panel`, larger `view`, or `status` surface | Typed declarative nodes, never HTML, JS, or React. |
| Start a user-triggered operation | A command in the command palette or an action on a surface | A receipt, not a message or an opened view. At most one effect: an existing workspace mutation **or** an isolated key/value patch. To show a computed result, save it in plugin KV and read it from a separate surface. |
| Observe supported workspace changes | Subscribe to exact event kinds | A typed subject, event epoch and revision. Return no effect when nothing needs writing. Not a cron job, a general event stream, or historical analytics. |

Guests have no ambient filesystem, network, database, environment, or operator credentials. Time, data, storage, and optional outbound HTTPS come only through the host. Do not put credentials in source, manifest, settings, or plugin KV. A read grant is not a write grant; a surface does not need `commands` unless you also declare a palette command. Start with a read-only surface if it answers the request.

**Example: “How many tasks did I complete this week?”** In `junban:plugin@0.1.0`, task reads and resync snapshots have no `completed-at` field or completion-date filter. `updated-at` on a queried task is its last edit, even when its status is completed. Don't use it, due dates, or operator HTTP as a history workaround. You can show **observed individual task completions since enablement** in the current week, using `task-completed` events and isolated KV. Direct ordinary `task-completed` snapshots have a task subject whose `updated-at` is the completion instant; use it only in that hook for that event. Bulk, recurring, parent-cascade, undo/restore, and gaps/offline delivery may be missing. Resync cannot rebuild those facts. Label this coverage in the UI even when the count is zero. Decide whether repeat completions count once per task or as separate actions and test accordingly. Use an explicit time zone (UTC is simplest; no profile-local date helper in this WIT) and an explicit interval such as Monday 00:00 UTC through, but not including, the next Monday. Sample `host-clock.wall-now` at render to select the week; use the snapshot instant, not delivery time, for the event's week. Store a bounded window of aggregate counts or IDs, not task titles or an unbounded event log.

## 2. Copy and build a starter

These shell instructions assume macOS or Linux with Rustup, Git, and Python 3. For TypeScript use Node.js **24.13.1** and npm **11.18.0**; they are build tools only, not a Junban runtime. Windows can build and run the components and verify signed packages, but the artifact tool's private signing operations intentionally require a supported Unix host. Build or obtain the **matching** artifact tool, server and adjacent plugin host; don't use a feature-off server or copy a debug host next to a release server. From the Junban checkout root:

```sh
export JUNBAN_ROOT="$PWD"
# Skip the build if you already have all three matching binaries from this checkout.
cargo build --locked --release -p junban-server -p junban-plugin-host -p junban-plugin-sdk \
  --features junban-plugin-sdk/artifact-cli \
  --bin junban-server --bin junban-plugin-host --bin junban-plugin-artifact
export JUNBAN_BIN_DIR="$JUNBAN_ROOT/target/release"
export ARTIFACT="$JUNBAN_BIN_DIR/junban-plugin-artifact"
```

The first host build can take minutes. Use `--release`: a debug Wasm host can miss activation deadlines. If you set `CARGO_TARGET_DIR`, set `JUNBAN_BIN_DIR` to its `release` directory instead.

Choose the [Rust starter](../plugins/templates/rust/) or the [TypeScript starter](../plugins/templates/typescript/). **Start in the directory where you want to create a new `my-plugin` folder.** Copy just the author files below, not any existing build outputs.

### Rust: read-only pending-task sidebar

```sh
mkdir my-plugin
starter="$JUNBAN_ROOT/plugins/templates/rust"
cp -R "$starter"/.gitignore "$starter"/Cargo.toml "$starter"/Cargo.lock \
  "$starter"/plugin-source.json "$starter"/src "$starter"/wit my-plugin/
cd my-plugin
rustup toolchain install 1.93.0 --profile minimal --target wasm32-wasip2
cargo +1.93.0 build --locked --release --target wasm32-wasip2
export COMPONENT="$PWD/target/wasm32-wasip2/release/junban_starter_panel.wasm"
```

`src/lib.rs` implements the generated `Guest` trait and exports `Plugin` with `export!`. `Cargo.toml` declares a `cdylib`; use **wasm32-wasip2**, not `wasm32-unknown-unknown` or `wasm32-wasip1`. Keep the pinned guest toolchain even if the Junban workspace uses a newer one: its WASI interface versions form part of the contract. The preview queries one pending task and displays its title or “No pending tasks.” It does not claim a total. If you change the Cargo package name, update `COMPONENT` (Cargo turns hyphens into underscores) and regenerate the lock; leave the toolchain and library type alone.

### TypeScript: bounded check-in command and Tools view

```sh
mkdir my-plugin
starter="$JUNBAN_ROOT/plugins/templates/typescript"
cp -R "$starter"/.gitignore "$starter"/package.json "$starter"/package-lock.json \
  "$starter"/plugin-source.json "$starter"/tsconfig.json "$starter"/src "$starter"/wit my-plugin/
cd my-plugin
npm ci
npm audit
npm run build
npm run inspect
export COMPONENT="$PWD/starter-command.wasm"
```

`npm run build` regenerates strict bindings from `wit/`, checks `src/plugin.ts` with `tsc`, and then runs JCO 1.42.0 with ComponentizeJS 0.24.0 and `--disable all`. Keep that switch: the TypeScript runtime profile allows **zero WASI imports**. The checked-in lock and scoped overrides select the patched author graph; don't run `npm audit fix --force` to replace the pinned componentizer. The command saves a one-byte flag in isolated KV; the view displays “No check-in yet.” or “Check-in saved.” Do not copy the shipped TypeScript reference's old build-tool lock or its artifact-provenance checker into a new plugin.

The first build downloads the JS tool graph and its platform build binaries. In a local starter build, the TypeScript package was about 13 MiB versus 132 KiB for Rust. Prefer Rust if package size matters. The npm override for JCO's `minimatch` dependency keeps the author build clear of [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249).

### Customize and inspect

- Change the top-level plugin ID, publisher ID/name, description and display name in `plugin-source.json`. Start with a unique lowercase kebab-case ID. Surface, action and command IDs used in guest code must match the manifest exactly. The local WIT world name and build file name can stay as-is. If renamed, update the Rust `generate!` world name or the TypeScript scripts (`-n`), and any output paths. The manifest's `wit` object always names `junban:plugin`, `plugin`, `0.1.0`—it describes the included public world, not your local world.
- In `wit/world.wit` keep `include junban:plugin/plugin@0.1.0;`. Add/remove only the `import junban:plugin/host-…@0.1.0;` lines you use. Never edit `wit/deps/junban-plugin/plugin.wit` to add data or change signatures. Rebuild after any change. In TS, `generated/interfaces/` is the quickest source of exact signatures after `npm run bindings`; do not edit generated declarations.
- In a TypeScript guest, use extensionless relative imports for local modules (for example `import { week } from "./week"`); JCO bundles the `.ts` file. Keep pure logic in its own module so Node 24 tests can import it directly (for example `./src/week.ts` from a `.mjs` test). Do not try to run the guest entry point or its `junban:` imports under Node.
- Inspect the finished component, not just the `.wit` inputs. TS `npm run inspect` calls `jco wit`; use the same binary for Rust, or `wasm-tools component wit "$COMPONENT"` if installed. To get the repo's pinned JCO for the Rust inspection, run `npm --prefix "$JUNBAN_ROOT/plugins/templates/typescript" ci` once, then `"$JUNBAN_ROOT/plugins/templates/typescript/node_modules/.bin/jco" wit "$COMPONENT"`. Expect exactly `junban:plugin/guest@0.1.0` as the export, the type-only `junban:plugin/types@0.1.0`, and just your intended `host-*` imports (`host-tasks` for the Rust starter, `host-storage` for TS). The Rust starter also imports exactly `wasi:io/error`, `wasi:io/streams`, `wasi:cli/environment`, `wasi:cli/exit`, and `wasi:cli/stderr`, all `@0.2.6`. This baseline doesn't inherit the process environment or provide general I/O. Don't ship an extra import even if the guest never calls it.

## 3. Use the WIT and manifest together

The complete public types and signatures are in each starter's `wit/deps/junban-plugin/plugin.wit`. Think of WIT as the typed boundary between the guest and Junban, not HTTP or a Node API.

| WIT import or behavior | Manifest permission / scope |
| --- | --- |
| `host-tasks.query-tasks`, `host-projects.query-projects`, `host-tags.query-tags` | `tasks:read`, `projects:read`, `tags:read`, respectively; `{}` scopes. |
| Return task, project, or tag mutation | `tasks:write`, `projects:write`, or `tags:write`; `{}` scope; no host write import. |
| Receive `handle-event` | `events:subscribe`, `{ "event_kinds": ["task-completed"] }` for that example. `subscriptions` must be the identical list, in WIT `event-kind` order. |
| `host-storage` reads and returned KV patch | `storage`; `{}` scope; only this plugin's keys. |
| `host-clock.wall-now` / `monotonic-ms` | No permission entry; add only the WIT import. UTC wall instant vs invocation-relative elapsed milliseconds, not a scheduler. |
| `host-settings.get-settings`, `host-log.log` | `settings`, `logging`, respectively; `{}` scopes. Settings are operator-owned, not writable by a guest. Keep logs bounded and free of user data or secrets. |
| Registered command / surface | `commands`; `ui:panel` for `panel/sidebar`, `ui:view` for `view/tools`, `view/navigation` or `view/workspace`, `ui:status` for `status/status`. `{}` scopes. Actions use the declared surface and action IDs. |
| `host-services.call-service` / provided service | `services:consume` with `{ "services": [{ "plugin_id": "other-plugin", "service_id": "lookup" }] }` matching exact declared dependency services; `services:provide` with `{}` for provided services. |
| `host-http.request` | `http` with exact HTTPS `origins` and `methods` lists. Request only if needed and approved. No arbitrary sockets, credentials, redirects to unapproved destinations, or HTTP during rendering/resync. A hook that calls HTTP may not also return a domain or KV effect. |

Use one `{ "capability": "…", "scope": {} }` item per unscoped capability, sorted by capability string; sort declaration lists and command inputs by ID, and keep action IDs and scoped lists sorted and unique. In `plugin-source.json` keep `schema_version: 1`, `version` a SemVer, `junban_compatibility` a SemVer range and `runtime_profile` either `rust` or `typescript`. Copy the starter's field names, including the required empty arrays. Unknown fields and duplicate JSON keys fail validation. The artifact tool derives the final manifest, `component_sha256` and `publisher.key_id`; never add these derived fields to source JSON. See the [package manifest contract](../goals/rust-rewrite/evidence/phase-7-package-contract.md) for settings, dependencies, and advanced declarations.

- **Guest exports:** keep all nine hooks. `activate`/`deactivate` are lifecycle hooks, not places to write; `invoke-command`, `handle-event` and `handle-surface-action` return `plugin-outcome`; `render-surface` returns UI only; `validate-settings` returns field/message issues; `call-service` returns typed data. `resync` acknowledges each host snapshot, then flushes and finalizes. If not maintaining a snapshot-derived index, copy the starter's exact acknowledgements: echo IDs/index/kind, return no segment, flush `complete`, finalize `leave-kv`. `replace-kv-with-staged-segments` replaces everything (an empty result erases all KV). Don't synthesize historical events from a current snapshot, and don't keep meaningful state only in memory. See the [hook and resync contract](../goals/rust-rewrite/evidence/phase-7-wit-contract.md#events-and-resync) before writing a snapshot-derived index.
- **Query:** copy the Rust starter's `TaskQuery` to start. In TS use camelCase and omit optional fields; the required fields for the same query are `{ tagIds: [], statuses: ["pending"], priorities: [], limit: 1 }`. Empty lists mean no filter. Project/tag lookups only page; tags are exact UUIDs, not names. `tag-ids` is all-of. Due dates are date-only `YYYY-MM-DD` with `[due-from, due-before)` endpoints; timestamps are RFC 3339 instants. Limits are `1..=100`; `next-cursor` is opaque and bound to query, limit and revision. Pass it unchanged with the same filters, restart from the first page on `cursor-stale`, and bound your work. Don't label a partial page as a total.
- **Values/errors:** Rust uses generated records, enum variants, `Option`/`Result`, `Vec<u8>`, and `i64`/`u64`. TS uses camelCase fields/functions, `undefined` or omission for options, `{ tag: "variant-name", val: value }` for variants with payloads, `bigint` for 64-bit integers, and `Uint8Array` for bytes. Return the success value directly, not `{ ok: … }`. Host result failures throw; guest result failures are thrown `PluginError` records `{ code, field?, message }`. Use the generated types rather than guessed result wrappers or general JavaScript errors.
- **Effects:** no effect is `PluginOutcome { effect: None }` in Rust and `{}` in TS. A single returned `kv-patch` can update 1–64 sorted unique keys, with 64 KiB total new values; the whole plugin is limited to 256 keys and 2 MiB. Keep only what your report needs. Domain effects use Junban's normal validation and receipt replay: create/patch/complete/uncomplete/cancel/reopen/delete task, bounded bulk tasks (1–500 unique IDs), create/patch/delete project or tag. Never loop on your own event effects. Don't ask for a domain write grant to update a report.
- **Surface:** start with a root `stack` at index 0 with no parent; its children have lower parent indices, unique IDs, and plain-text content. Return the exact declared `surface-id`. Use heading, text, metric, progress, inputs/buttons or the other generated variants; a surface is limited to 256 nodes, depth 8 and 32 KiB. Input/button action IDs must be declared. A read-only render may read granted data or KV; it cannot write or use HTTPS.

## 4. Pack, sign and verify

From the plugin folder after rebuilding (`COMPONENT` must point to the final `.wasm`):

```sh
export SOURCE="$PWD/plugin-source.json"
export OUT="$(mktemp -d "${TMPDIR:-/tmp}/junban-plugin-package.XXXXXXXX")"
export PACKAGE="$OUT/plugin.jbp"
export PUBLIC_KEY="$OUT/author.pub"
"$ARTIFACT" source-manifest check "$SOURCE"
(
  set -eu
  umask 077
  key_dir="$(mktemp -d /var/tmp/junban-author.XXXXXXXX)"
  trap 'rm -f -- "$key_dir/seed"; rmdir -- "$key_dir"' EXIT
  head -c 32 /dev/urandom > "$key_dir/seed"
  "$ARTIFACT" key public --key-file "$key_dir/seed" --output "$PUBLIC_KEY"
  "$ARTIFACT" package sign --source "$SOURCE" --component "$COMPONENT" \
    --key-file "$key_dir/seed" --output "$PACKAGE"
)
"$ARTIFACT" package verify --source "$SOURCE" --component "$COMPONENT" --package "$PACKAGE"
```

The SDK packs and signs in one step; no registry/index signing is needed. The seed is **32 raw bytes**, not a PEM key, hex string, or password. Mode `0600` in a `0700` directory; no links. **Don't use `.cache`, `$TMPDIR`, a Git checkout, `target`, a profile, or any package-manager cache for the seed**. Signing rejects forbidden path components even with correct permissions. Use the explicit `/var/tmp` location above and destroy the throwaway seed after signing. A subsequent build needs a fresh output path; the tool refuses to overwrite. Keep the `.jbp` and independently derived public key, never the private seed. A new throwaway signer is fine for a new trial, but not a publisher continuity plan for real updates.

## 5. Install, grant, enable and test on an empty profile

The [smoke helper](../plugins/templates/smoke.py) uses only Python 3's standard library. It starts `junban-server` with a **new** temporary profile, `127.0.0.1:0`, and empty web directory; uses only that instance's private operator bearer without printing it; and stops the server and removes the profile on exit. Calling `install_and_enable` opts in to trusting the test signer, allowing community plugins, granting the exact listed permissions and enabling **in that disposable profile only**. It compares the preview with independently supplied key bytes and the exact permission scopes you list. Never point an equivalent script at a real profile or expose the test server to the network.

**Rust starter smoke:** use the exact starter and its package before changing IDs. The same steps work for your plugin with its reviewed literals and fixture.

```sh
PYTHONPATH="$JUNBAN_ROOT/plugins/templates" python3 - \
  "$JUNBAN_BIN_DIR" "$PACKAGE" "$PUBLIC_KEY" <<'PY'
import sys
from smoke import PLUGINS, disposable_server, install_and_enable, render

bin_dir, package, public_key = sys.argv[1:]
plugin = "starter-panel"
with disposable_server(bin_dir) as request:
    install_and_enable(request, package, public_key, plugin, [
        {"capability": "tasks:read", "scope": {}},
        {"capability": "ui:panel", "scope": {}},
    ])
    def text():
        surface = render(request, plugin, "pending-preview", "panel")
        return surface["nodes"][1]["content"]["val"]["text"]

    assert text() == "No pending tasks."
    task = request("POST", "/api/v1/tasks", {"title": "Review the starter plugin"})
    assert text() == "Review the starter plugin"
    task_id = task["event"]["affected"]["task_ids"][0]
    request("POST", f"/api/v1/tasks/{task_id}/complete")
    assert text() == "No pending tasks."
    request("POST", f"{PLUGINS}/{plugin}/disable")
    request("DELETE", f"{PLUGINS}/{plugin}")
    print("PASS: enabled, rendered, excluded a completed task, disabled and uninstalled")
PY
```

**TypeScript starter smoke:** after packing the TS component instead, run:

```sh
PYTHONPATH="$JUNBAN_ROOT/plugins/templates" python3 - \
  "$JUNBAN_BIN_DIR" "$PACKAGE" "$PUBLIC_KEY" <<'PY'
import sys
from smoke import PLUGINS, disposable_server, install_and_enable, invoke_command, render

bin_dir, package, public_key = sys.argv[1:]
plugin = "starter-command"
with disposable_server(bin_dir) as request:
    install_and_enable(request, package, public_key, plugin, [
        {"capability": "commands", "scope": {}},
        {"capability": "storage", "scope": {}},
        {"capability": "ui:view", "scope": {}},
    ])
    def text():
        surface = render(request, plugin, "check-in", "view")
        return surface["nodes"][1]["content"]["val"]["text"]

    assert text() == "No check-in yet."
    invoke_command(request, plugin, "save-check-in")
    assert text() == "Check-in saved."
    request("POST", f"{PLUGINS}/{plugin}/disable")
    request("DELETE", f"{PLUGINS}/{plugin}")
    print("PASS: enabled, command completed, saved state rendered, disabled and uninstalled")
PY
```

For an event plugin, seed excluded tasks before enabling and send ordinary task updates through the same fixture API, not SQLite. Event processing is asynchronous: request a fresh render with a short, bounded wait for the expected value. Prove the empty/negative result as well as the change. Check time-boundary logic in an isolated unit test with fixed inputs; don't move the real machine's clock.

### What the operator must review before a real install

Local package install uses operator HTTP, not the Junban CLI or MCP. For real data the operator must inspect and explicitly approve each transition; don't reuse the temporary-profile helper or let generated guest code do any of this. The [OpenAPI contract](../openapi/junban-v1.json) defines the wire shapes. Below, paths are relative to `/api/v1/plugins`. Send the operator bearer privately in an `Authorization` header; writes need a fresh `Idempotency-Key` UUID.

1. `POST /packages/inspect`: upload the exact `.jbp` bytes as `application/octet-stream`. Review ID, version, compatibility, package SHA-256, signer fingerprint (`SHA-256` of the raw public key), permission scopes/hash, contributions and dependencies. Verify the signer against an independent public key, not a key taken only from the package. No trust or install occurs yet.
2. If you approve community plugins for this profile, turn off Restricted Mode in **Settings → Extensions** with its safety confirmation (`PUT /community-policy` body `{"enabled":true}`). Trust the exact key with `PUT /publishers/{publisher_key_id}`, body `{"public_key_base64":"…"}`. Trust and policy are distinct and both must permit local install.
3. `POST /packages/install`: upload the same bytes as `application/octet-stream`. Supply these six URL-encoded **query parameters** from inspection: `expected_plugin_id`, `expected_version`, `expected_package_sha256`, `expected_publisher_key_id`, `expected_permission_hash`, and `expected_compatibility` (from `junban_compatibility`). Install is disabled by default. Don't send replace/downgrade flags unless the operator reviewed that explicit change.
4. `GET /{plugin_id}`; review exact requested permissions and the installed `package_generation`. `PUT /{plugin_id}/grants` with `{"package_generation":<current generation>,"permissions":[...]}` and then `POST /{plugin_id}/enable` after approval. Confirm the plugin is active and its entry is in `GET /contributions`. Render and command/action requests copy `package_generation`, `activation_epoch` and `host_session_id` from that exact live contribution; a command also sends its typed `values`. Check `status == "completed"` even on HTTP 200.
5. Manage the installed plugin in **Settings → Extensions**. Look in the sidebar for a panel, under **Tools** for the starter view, or press Ctrl/Cmd+Shift+P for a palette command. If a surface shows old state after an action or event, close/reopen it or reload. Disable suspends it and preserves KV; Uninstall removes the plugin and its state, after confirmation. HTTP equivalents: `POST /{plugin_id}/disable` and `DELETE /{plugin_id}`. Review any new version as a new package; permission changes or replacement require a fresh generation-bound grant.

## Common errors

| What you see | What to check |
| --- | --- |
| `invalid signing key` / custody error | Use the raw 32-byte seed from the `/var/tmp` recipe. Check file mode and every parent path component, particularly `.cache` or a checkout. Do not disable custody checks or put key bytes into argv. |
| `component authority is invalid: import ABI` | Compare the exact WIT and actual component imports (`jco wit`; `jco print` for methods). Older validators require every method of an imported Junban interface; a Rust release optimizer can trim unused ones. If you use `host-clock` on such a build, use `monotonic-ms` as well as `wall-now` (e.g. to bound a read); for `host-storage`, use both `get-kv` and `list-kv` (e.g. use a bounded list for rendering and a specific key read for updating). Both calls must survive release optimization. Don't add unrelated interfaces or widen grants. |
| Unexpected WASI import / wrong artifact | Use the exact Rust target/toolchain and no ambient APIs (e.g. no `SystemTime::now`, filesystem or HTTP client); TS uses `--disable all`, no Node or process APIs in guest code. Confirm the file is a component, not a native library, WIT text, or core Wasm module. |
| TS `UNRESOLVED_IMPORT`, or type/variant errors | JCO can warn it is treating a declared `junban:` import as an external before successfully resolving its WIT interface. Check that the build succeeds and `jco wit` contains the expected import. Don't install an npm package for `junban:`. Regenerate strict bindings; use generated camelCase fields, tagged variants and options. A real unresolved import or type error must be fixed. |
| `403 operator_required` or `409 conflict` installing | Use the disposable server's operator credentials, not an automation bearer. Check both community policy and exact publisher trust before installation, then all six URL-encoded preview confirmations. Do not change policy on a real profile to get a test passing. |
| `409` when replacing grants or dispatching | Read the current generation or fetch `/contributions` again, re-review differences and use the exact fresh fence. An old activation epoch/session should fail. |
| `422` at inspection or signing error | Run `source-manifest check`, inspect the actual imports/exports, and `package verify` with the exact same bytes. Check IDs, required fields, scopes, kind/location, and list ordering. The component limit is 32 MiB. |
| `503 plugin_runtime_unavailable` / enable doesn't publish an entry | Check that server and host are matching optimized binaries in the same directory, then inspect Extensions runtime status and server diagnostics. A slow or failed activation is not success just because `desired_enabled` is true. Treat missing contribution as a failure; check resync acknowledgements and guest traps. |
| Command gets HTTP 200, but nothing happened | Read terminal status/rejection. Some older browser versions can't supply declared inputs; use the fenced HTTP command in the disposable test. A command receipt can't display a report, and a stale browser surface may need reopening. |
| Opening a plugin command in the palette blanks the page | Some older app versions have a palette UI bug. Reload the page and test with `invoke_command` over disposable operator HTTP instead; don't change the plugin ID or requested permissions to mask it. |

## Before handing it over

- [ ] Explain what the plugin reads, writes and shows, and state unsupported history, dates, time zones and other coverage in the UI where applicable.
- [ ] Keep only the required permissions/scopes; check the locked build, actual component imports, source manifest, and public package verification.
- [ ] Record the independent signer fingerprint and exact `.jbp` digest for review. Clean up the throwaway private seed; never log credentials.
- [ ] Show install-disabled, reviewed grants, enable/active, expected output and a negative case on a fresh test profile. Disable/uninstall and stop the test server.
- [ ] Deliver the source, `.jbp`, and separate public key with user-facing usage, operator approval and removal steps; make no changes to a real profile without its operator's explicit approval.

## Tested with

Both starters were built, inspected, signed, verified, installed, granted, enabled, and exercised through the operator API on separate disposable Linux profiles. The TypeScript starter's `npm audit` reported zero vulnerabilities. A fresh coding agent using only this guide and its linked author materials built a third plugin, **Observed Weekly Completions**, from the TypeScript starter. Its signed package rendered zero with a pre-enable completion and a pending task, then one after an ordinary completion. It also passed a UTC week-boundary test and was disabled and uninstalled.
