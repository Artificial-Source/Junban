# Make a Junban plugin with an AI assistant

You do not have to program. Give your coding assistant the prompt below and a checkout of the Junban version you run. A plugin is a signed `.jbp` file containing a WebAssembly component and a manifest. Junban runs it outside the main process, grants only the declared permissions you approve, and renders its UI. **A signature identifies the signer and protects the bytes; it does not make the plugin safe.** Ask the assistant to test with fake tasks on a fresh profile first.

## Copy-paste prompt

> Build a Junban plugin that **[my request]**. First tell me what it can really observe, what it needs to read or change, and where I’ll see the result. Use the official starter and a disposable profile. Show me the result and permission list; don’t trust a publisher or enable anything on my real profile.

Give your assistant this guide as well. Ask it for a signed package, the source and the separate public key. Have it test one result that should appear and one that shouldn't. Never give it your real access token or signing key.

## 1. Decide what the plugin can do

| User need                           | Use                                                        | What it returns                                                                                                                                                                                                         |
| ----------------------------------- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Show a preview, report, or badge    | Sidebar `panel`, larger `view`, or `status` surface        | Typed declarative nodes, never HTML, JS, or React.                                                                                                                                                                      |
| Start a user-triggered operation    | A command in the command palette or an action on a surface | A receipt, not a message or an opened view. At most one effect: an existing workspace mutation **or** an isolated key/value patch. To show a computed result, save it in plugin KV and read it from a separate surface. |
| Observe supported workspace changes | Subscribe to exact event kinds                             | A typed subject, event epoch and revision. Return no effect when nothing needs writing. Not a cron job, a general event stream, or historical analytics.                                                                |

Guests have no ambient filesystem, network, database, environment, or operator credentials. Time, data, storage, and optional outbound HTTPS come only through the host. Do not put credentials in source, manifest, settings, or plugin KV. A read grant is not a write grant; a surface does not need `commands` unless you also declare a palette command. Start with a read-only surface if it answers the request.

**Example: “How many tasks did I complete this week?”** Add `import junban:plugin/host-completions@0.1.0;` to the starter's `wit/world.wit`. Keep the public world at `0.1.0`. Call `host-completions.count-completed` without a window from `render-surface`: `host_completions::count_completed(None)` in Rust or `countCompleted(undefined)` in TypeScript (import it from `"junban:plugin/host-completions@0.1.0"`). Request just `tasks:read` and the permission for your surface, for example `ui:panel`. No KV, subscriptions, clock import, commands or task writes are needed. Remove the starter imports and manifest declarations you aren't using.

The host counts **retained tasks that are currently completed**, once each, by their effective completion time. It includes tasks finished before the plugin was installed, later edits, cascades, bulk completions and the original completed task in a recurring series (not its pending successor). Undo/uncomplete, reopen and deletion exclude a task; redo or another completion counts it once if its effective completion falls in the window. This is not a count of every completion action ever taken.

The default week uses the saved week start and the local calendar of the computer running Junban, not the browser time zone or a rolling seven days. The returned `as-of-date`, `from`, `before`, `count` and `daily` describe one bounded snapshot. `daily` contains one count per civil day starting at `from`, in date order with explicit zeros; the sum equals `count`. The summary includes no task IDs or text. An explicit `completion-window { from, before }` accepts `YYYY-MM-DD` dates, includes `from`, excludes `before` and spans 1–31 civil days. Display the window with the count so users can tell which week they're looking at. Let the host handle local midnight and daylight saving; don't convert dates to UTC in the guest. Requery on render, including after a resync. A no-op `resync` hook must not query the host. If the call fails or the profile exceeds 20,000 retained completed tasks, show that the count is unavailable. The host never returns a truncated number.

On an older host without that import, the exact report is unsupported. Task reads and resync snapshots don't include completion timestamps. `updated-at` is the last edit, not the completion time. Due dates, events since enablement and operator HTTP aren't substitutes. A guest that only observes events must label that narrower coverage or decline the report. The small aggregate leaves the existing task-view, event and resync signatures intact for older signed plugins; it does not give an event subscriber later-edited task text.

**Which host supports weekly counts?** The first source version is the `wave-4-product` build containing [`history.wit`](../crates/junban-plugin-sdk/wit/history.wit), not a tagged release. Use the server and adjacent host built from the revision linked by **Settings → Extensions → Make a plugin with AI**, or a later revision containing that interface. The starter’s `^0.1` range alone does not distinguish earlier 0.1.0 builds. The preceding desktop build rejected a signed weekly panel during package inspection with HTTP 409 `conflict` (“operation conflicts with current state”); nothing was installed. That older message doesn't identify the missing import. If your component imports `host-completions`, check the host revision before changing anything. Do not broaden grants or trust the signer to get past an inspection error.

In builds with the newer inspection diagnostic, an unsupported import produces HTTP 422 `unsupported_plugin_import` **before installation**. For example: “This plugin needs `junban:plugin/host-notes@0.1.0`, which this version of Junban does not provide.” Compare the named interface or function to the matching kit’s WIT. Change the guest to use a supported interface, or use a Junban build that implements the one it needs.

## 2. Copy and build a starter

These commands assume macOS or Linux with Git, Rustup and Python 3. Tool pins for this checkout (November 2026):

| Use                                            | Tools                                                                                                                                                            |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Junban server, adjacent host and artifact tool | Workspace `rust-toolchain.toml` (Rust **1.100.0**); use all three from the same checkout.                                                                        |
| Standalone Rust guest                          | Rust **1.93.0**, `wasm32-wasip2`, locked `wit-bindgen` **0.51.0**. Use `cargo-audit` to audit this guest's lockfile.                                             |
| Standalone TypeScript guest                    | Node.js **24.13.1**, npm **11.18.0**, TypeScript **6.0.3**, JCO **1.42.0** and ComponentizeJS **0.24.0** from its own lockfile. None are required to run Junban. |

For an **unsigned component-only handoff**, skip the host build below. Copy the starter, build the guest and inspect its imports. Give the operator your source and component; signing and testing on a disposable profile still have to happen before you can claim it works in Junban.

Windows can build and run components and verify signed packages, but the artifact tool's private signing operations require a supported Unix host. Build or obtain the **matching** artifact tool, server and adjacent plugin host; don't use a feature-off server or copy a debug host next to a release server. From the Junban checkout root:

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
# Install the lockfile audit tool if not already available.
cargo +1.100.0 install --locked cargo-audit --version 0.23.0
rustup toolchain install 1.93.0 --profile minimal --target wasm32-wasip2
cargo +1.93.0 build --locked --release --target wasm32-wasip2
# If the audit subcommand isn't installed, first run: cargo install --locked cargo-audit
cargo audit --file Cargo.lock
export COMPONENT="$PWD/target/wasm32-wasip2/release/junban_starter_panel.wasm"
```

`src/lib.rs` implements the generated `Guest` trait and exports `Plugin` with `export!`. `Cargo.toml` declares a `cdylib`; use **wasm32-wasip2**, not `wasm32-unknown-unknown` or `wasm32-wasip1`. Keep the pinned guest toolchain even if the Junban workspace uses a newer one: its WASI interface versions form part of the contract. Use `tasks::task_query(limit)` for an unfiltered first page and `tasks::task_page(&query)` for a typed page or a structured guest error. The preview asks for one pending task and displays its title or “No pending tasks.” It does not claim a total.

You can change the display name and plugin ID without renaming the Cargo package. If you also rename the Cargo package, first finish the locked starter build above. Then rename it, run `cargo +1.93.0 update --offline --workspace` to refresh the lock entry without upgrading dependencies, and point `COMPONENT` at the new `.wasm` (Cargo turns hyphens into underscores).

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

`npm run build` regenerates strict bindings from `wit/`, checks `src/` with `tsc`, and runs JCO with `--disable all`. Keep that switch: the TypeScript runtime profile allows **zero WASI imports**. Don't run `npm audit fix --force` to replace the pinned componentizer. The command returns `setKv(key, bytes)`, a one-key effect (not an immediate write), and the view uses `readKv(key)` to show “No check-in yet.” or “Check-in saved.” Host errors aren't treated as missing data. Do not copy the shipped reference's historical lock or its artifact-provenance checker into a new plugin.

If a fresh `npm audit` finds an advisory, keep the report and stop before distributing the package. Check for an updated official starter. If you maintain your own copy, update the affected author-tool dependency and lockfile, then repeat `npm ci`, `npm audit`, build and inspect. Do not suppress an advisory or assume it changes the Junban runtime.

The first build downloads the JS tool graph and its platform build binaries. In a local starter build, the TypeScript package was about 13 MiB versus 132 KiB for Rust. Prefer Rust if package size matters. The npm override for JCO's `minimatch` dependency keeps the author build clear of [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249).

### Customize and inspect

- Change the top-level plugin ID, publisher ID/name, description and display name in `plugin-source.json`. Start with a unique lowercase kebab-case ID. Surface, action and command IDs used in guest code must match the manifest exactly. The local WIT world name and build file name can stay as-is. If renamed, update the Rust `generate!` world name or the TypeScript scripts (`-n`), and any output paths. The manifest's `wit` object always names `junban:plugin`, `plugin`, `0.1.0`—it describes the included public world, not your local world.
- In `wit/world.wit` keep `include junban:plugin/plugin@0.1.0;`. Add/remove only the public `host-*` imports you use. Never edit the dependency files in `wit/deps/junban-plugin/` or generated declarations to invent a signature; copy the dependencies from the matching kit version. Rebuild after any change. In TS, check `generated/interfaces/` after `npm run bindings`.
- In a TypeScript guest, use extensionless relative imports for local modules (for example `import { week } from "./week"`); JCO bundles the `.ts` file. Keep pure logic in its own module so Node 24 tests can import it directly (for example `./src/week.ts` from a `.mjs` test). Do not try to run the guest entry point or its `junban:` imports under Node.
- When removing a host import, remove the starter module that uses it as well. For example, delete `src/kv.ts` for a read-only TypeScript panel without `host-storage`: the strict check includes all of `src/`, not just files bundled by the entry point.
- Inspect the finished component, not just the `.wit` inputs. TS `npm run inspect` calls `jco wit`; use the same binary for Rust, or `wasm-tools component wit "$COMPONENT"` if installed. For pinned JCO without modifying the starter, copy the TypeScript starter's `package.json` and `package-lock.json` into an empty tools directory, run `npm ci` there, then run its `node_modules/.bin/jco wit "$COMPONENT"`. Expect exactly `junban:plugin/guest@0.1.0` as the export. `junban:plugin/types@0.1.0` and, for a history guest, `junban:plugin/completion-types@0.1.0` are type-only imports. Check that callable `host-*` imports match your permissions (`host-tasks` for the Rust starter, `host-storage` for TS, `host-completions` for the weekly count). The Rust starter also imports exactly `wasi:io/error`, `wasi:io/streams`, `wasi:cli/environment`, `wasi:cli/exit`, and `wasi:cli/stderr`, all `@0.2.6`. This baseline doesn't inherit the process environment or provide general I/O. Don't ship an extra import even if the guest never calls it.

## 3. Use the WIT and manifest together

The public types and signatures are in the starter's `wit/deps/junban-plugin/`: `plugin.wit` for the base world and `history.wit` for the optional completion read. WIT is the typed boundary between the guest and Junban, not HTTP or a Node API.

| WIT import or behavior                                                           | Manifest permission / scope                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host-tasks.query-tasks`, `host-projects.query-projects`, `host-tags.query-tags` | `tasks:read`, `projects:read`, `tags:read`, respectively; `{}` scopes.                                                                                                                                                                                               |
| `host-completions.count-completed`                                               | `tasks:read`, `{}` scope. Available in render, effect and service calls, not during resync. Exact total and daily counts for the current owner-local week by default, or a custom half-open 1–31 day window. No task IDs, text or historical event log.              |
| Return task, project, or tag mutation                                            | `tasks:write`, `projects:write`, or `tags:write`; `{}` scope; no host write import.                                                                                                                                                                                  |
| Receive `handle-event`                                                           | `events:subscribe`, `{ "event_kinds": ["task-completed"] }` for that example. `subscriptions` must be the identical list, in WIT `event-kind` order.                                                                                                                 |
| `host-storage` reads and returned KV patch                                       | `storage`; `{}` scope; only this plugin's keys.                                                                                                                                                                                                                      |
| `host-clock.wall-now` / `monotonic-ms`                                           | No permission entry; add only the WIT import. UTC wall instant vs invocation-relative elapsed milliseconds, not a scheduler.                                                                                                                                         |
| `host-settings.get-settings`, `host-log.log`                                     | `settings`, `logging`, respectively; `{}` scopes. Settings are operator-owned, not writable by a guest. Keep logs bounded and free of user data or secrets.                                                                                                          |
| Registered command / surface                                                     | `commands`; `ui:panel` for `panel/sidebar`, `ui:view` for `view/tools`, `view/navigation` or `view/workspace`, `ui:status` for `status/status`. `{}` scopes. Actions use the declared surface and action IDs.                                                        |
| `host-services.call-service` / provided service                                  | `services:consume` with `{ "services": [{ "plugin_id": "other-plugin", "service_id": "lookup" }] }` matching exact declared dependency services; `services:provide` with `{}` for provided services.                                                                 |
| `host-http.request`                                                              | `http` with exact HTTPS `origins` and `methods` lists. No arbitrary sockets, credentials or HTTP during rendering/resync. Redirect responses can be returned but are never followed automatically. A hook that calls HTTP may not also return a domain or KV effect. |

Use one `{ "capability": "…", "scope": {} }` item per unscoped capability, sorted by capability string; sort declaration lists and command inputs by ID, and keep action IDs and scoped lists sorted and unique. In `plugin-source.json` keep `schema_version: 1`, `version` a SemVer, `junban_compatibility` a SemVer range and `runtime_profile` either `rust` or `typescript`. Copy the starter's field names, including the required empty arrays. Unknown fields and duplicate JSON keys fail validation. The artifact tool derives the final manifest, `component_sha256` and `publisher.key_id`; never add these derived fields to source JSON. See the [package manifest contract](../goals/rust-rewrite/evidence/phase-7-package-contract.md) for settings, dependencies, and advanced declarations.

- **Guest exports:** keep all nine hooks. `activate`/`deactivate` are lifecycle hooks, not places to write; `invoke-command`, `handle-event` and `handle-surface-action` return `plugin-outcome`; `render-surface` returns UI only; `validate-settings` returns field/message issues; `call-service` returns typed data. For guests that don't keep a snapshot-derived index, use `resync::leave_kv(page)` in Rust or `leaveKv(page)` in TS: echo the IDs and indices, stage nothing, flush `complete`, finalize `leave-kv`. The other choice, `replace-kv-with-staged-segments`, replaces all KV (nothing staged means erase all). Don't synthesize old events from a snapshot. See the [hook and resync contract](../goals/rust-rewrite/evidence/phase-7-wit-contract.md#events-and-resync) if building an index.
- **Query pages:** in TS the required fields for a one-task pending preview are `{ tagIds: [], statuses: ["pending"], priorities: [], limit: 1 }`. Omit optional fields; empty lists mean no filter. Project/tag lookups only page; tags are exact UUIDs and `tag-ids` is all-of. Due dates use `[due-from, due-before)` civil dates; timestamps are RFC 3339 instants. Limits are `1..=100`; `next-cursor` is opaque and bound to filters, limit and revision. Pass it unchanged with the same filters and restart from the first page on `cursor-stale`. Bound your work; never label a partial page as a total.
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

## 5. Test a signed package on a disposable profile

The [smoke helper](../plugins/templates/smoke.py) uses the Python 3 standard library. `smoke_plugin` always creates its own new loopback profile and shuts it down and removes it when done. **This is automation for test fixtures, not operator approval.** It checks the independent test key and expected permissions, then automatically allows community plugins, trusts that test signer, installs disabled, grants and enables. It accepts no URL, existing profile or credential. For a manual test on a new loopback profile, use `disposable_server(bin_dir)` for an authenticated request function with no automatic trust, policy change, grant or activation, and stop for each decision in [Review and install](#6-review-and-install-an-external-plugin).

**Rust starter smoke:** use the exact starter and its package before changing IDs. The same steps work for your plugin with its reviewed literals and fixture.

```sh
PYTHONPATH="$JUNBAN_ROOT/plugins/templates" python3 - \
  "$JUNBAN_BIN_DIR" "$PACKAGE" "$PUBLIC_KEY" <<'PY'
import sys
from smoke import PLUGINS, render, smoke_plugin

bin_dir, package, public_key = sys.argv[1:]
plugin = "starter-panel"
with smoke_plugin(bin_dir, package, public_key, plugin, [
    {"capability": "tasks:read", "scope": {}},
    {"capability": "ui:panel", "scope": {}},
]) as request:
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
from smoke import PLUGINS, invoke_command, render, smoke_plugin

bin_dir, package, public_key = sys.argv[1:]
plugin = "starter-command"
with smoke_plugin(bin_dir, package, public_key, plugin, [
    {"capability": "commands", "scope": {}},
    {"capability": "storage", "scope": {}},
    {"capability": "ui:view", "scope": {}},
]) as request:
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

Test the empty and negative cases as well as the change. For the weekly report, complete some fake tasks before installation: include direct, bulk and parent/child completions, one that's edited later and one that is undone. Include a previous-week completion and one near the profile's local midnight. Verify the exact count independently, then disable the plugin and check its panel or view disappears. Use fixed inputs to test date boundaries; never change the real machine's clock. For event plugins, delivery is asynchronous: re-render with a short, bounded wait for the expected value.

## 6. Review and install an external plugin

**For the operator, not for the coding assistant.** Rehearse on a separate loopback profile with a matching optimized host next to the server. Local-package inspection, publisher trust and installation use [operator HTTP](../openapi/junban-v1.json), not Junban CLI, MCP or guest calls. Do not use the automated smoke helper on real data. The paths below are relative to `/api/v1/plugins`; use your operator credential privately and a fresh `Idempotency-Key` UUID for each distinct mutation. Do not paste the credential into a command, log or chat.

1. **Inspect without changing anything.** `POST /packages/inspect` with the exact `.jbp` bytes as `application/octet-stream`. Read the name, ID, version, package SHA-256, signer fingerprint, compatibility, exact permission scopes, dependencies and contributions. Inspection neither trusts nor installs the package.
2. **Verify the signer independently.** Obtain the raw public key from the signer over a separate trusted channel. Compare it to the decoded `publisher_public_key_base64`; its SHA-256 must equal `publisher_key_id`. An unknown signer means no trust decision was made, not that the file is known unsafe. Even a valid signature does not establish that the plugin is safe. Stop if the key, digest or permissions aren't what you expected.
3. **Make two separate decisions.** If you choose to allow community packages on this profile, confirm turning off Restricted Mode in **Settings → Extensions**. Leave it on if you do not want that policy change. If you independently choose to trust this publisher, `PUT /publishers/{publisher_key_id}` with `{"public_key_base64":"<independently verified key>"}`. Neither decision grants or enables the plugin; both must permit a local install.
4. **Install disabled.** Send the same inspected bytes to `POST /packages/install` as `application/octet-stream`. Check all six values and send them as URL-encoded query parameters, not in the body:

   - [ ] `expected_plugin_id` = `plugin_id`
   - [ ] `expected_version` = `version`
   - [ ] `expected_package_sha256` = `package_sha256`
   - [ ] `expected_publisher_key_id` = `publisher_key_id`
   - [ ] `expected_permission_hash` = `permission_hash`
   - [ ] `expected_compatibility` = `junban_compatibility`

   Do not send replace/downgrade flags for a new install. Read `GET /{plugin_id}` and confirm it is disabled, with no grants or contribution.

5. **Review and grant, still disabled.** In **Settings → Extensions**, expand the new plugin and choose **Approve Permissions** to review its exact capabilities and scopes. The API equivalent is `PUT /{plugin_id}/grants` with `{"package_generation":<reviewed generation>,"permissions":[<reviewed permissions and scopes>]}`. If the package changes while you review it, discard the old review and inspect the new package; never substitute a new generation into an old approval.
6. **Enable separately.** Turn on only this plugin in Extensions, or `POST /{plugin_id}/enable`. Check that it becomes active and appears in `GET /contributions`. Look in the sidebar for a panel, under **Tools** for a Tools view, or in the command palette for a registered command. For operator HTTP render/command/action calls, copy `package_generation`, `activation_epoch` and `host_session_id` from the exact live contribution. A command also sends its typed `values`; HTTP 200 isn't success unless its terminal `status` is `"completed"`.
7. **Disable or uninstall.** Turn off the plugin (API: `POST /{plugin_id}/disable`) and check the contribution disappears. Disable preserves isolated KV. Uninstall (`DELETE /{plugin_id}`) removes the installation and its data; use the in-app confirmation when operating through Extensions.

If any step is denied, stop. Read the current policy, trust, installed generation, grants and contribution as appropriate before proceeding; a refusal doesn't roll back an earlier, separately confirmed decision. If a response is lost, do not guess whether the change took effect and do not blindly retry. Check that step's current state first.

## Common errors

| What you see                                                              | What to check                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invalid signing key` / custody error                                     | Use the raw 32-byte seed from the `/var/tmp` recipe. Check file mode and every parent path component, particularly `.cache` or a checkout. Do not disable custody checks or put key bytes into argv.                                                                                                                                                                                         |
| `component authority is invalid: import ABI` / `wrong function signature` | Compare the named import's version, member and signature with the kit (`jco wit`; `jco print` for members). Rust can trim unused members of a host interface; that is allowed. Remaining members must exactly match canonical WIT. Don't add dummy calls, change WIT signatures or widen permissions to pass validation.                                                                     |
| Unexpected WASI import / wrong artifact                                   | Use the exact Rust target/toolchain and no ambient APIs (e.g. no `SystemTime::now`, filesystem or HTTP client); TS uses `--disable all`, no Node or process APIs in guest code. Confirm the file is a component, not a native library, WIT text, or core Wasm module.                                                                                                                        |
| TS `UNRESOLVED_IMPORT`, or type/variant errors                            | JCO can warn it is treating a declared `junban:` import as an external before successfully resolving its WIT interface. Check that the build succeeds and `jco wit` contains the expected import. Don't install an npm package for `junban:`. Regenerate strict bindings; use generated camelCase fields, tagged variants and options. A real unresolved import or type error must be fixed. |
| `403 operator_required` or `409 conflict` installing                      | Use the disposable server's operator credentials, not an automation bearer. Check both community policy and exact publisher trust before installation, then all six URL-encoded preview confirmations. Do not change policy on a real profile to get a test passing.                                                                                                                         |
| `409` when replacing grants or dispatching                                | Read the current generation or fetch `/contributions` again, re-review differences and use the exact fresh fence. An old activation epoch/session should fail.                                                                                                                                                                                                                               |
| `422` at inspection or signing error                                      | Run `source-manifest check`, inspect the actual imports/exports, and `package verify` with the exact same bytes. Check IDs, required fields, scopes, kind/location, and list ordering. The component limit is 32 MiB.                                                                                                                                                                        |
| `503 plugin_runtime_unavailable` / enable doesn't publish an entry        | Check that server and host are matching optimized binaries in the same directory, then inspect Extensions runtime status and server diagnostics. A slow or failed activation is not success just because `desired_enabled` is true. Treat missing contribution as a failure; check resync acknowledgements and guest traps.                                                                  |
| Command gets HTTP 200, but nothing happened                               | Read terminal status/rejection. A command receipt can't display a report. Reopen the view to read confirmed data; don't treat a failed command as an empty result.                                                                                                                                                                                                                           |

## Before handing it over

- [ ] Explain what the plugin reads, writes and shows, and state unsupported history, dates, time zones and other coverage in the UI where applicable.
- [ ] Keep only the required permissions/scopes. Check the locked build, declared manifest and the finished component’s imports and exports.
- [ ] **Unsigned handoff:** deliver the source, manifest and `.wasm` component. Report the build, inspection and tests you actually ran. Stop here; an unsigned component is not an installable `.jbp`, and passing guest tests does not establish live behavior.
- [ ] **Signed handoff:** verify the package and record the independent signer fingerprint and exact `.jbp` digest. Clean up the throwaway private seed; never log credentials.
- [ ] On a fresh test profile, show install-disabled, reviewed grants, enable/active, the expected output and a negative case. Disable/uninstall and stop the test server.
- [ ] Deliver the source, verified `.jbp`, separate public key, usage, approval and removal steps. Do not change a real profile without its operator’s explicit approval.
