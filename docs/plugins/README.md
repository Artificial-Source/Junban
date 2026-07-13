# Plugin Docs

This section is the fastest way for developers and AI agents to understand how to build plugins for Junban.

## Read In This Order

1. `docs/plugins/API.md`
2. `docs/plugins/EXAMPLES.md`
3. `docs/backend/PLUGINS.md` if you need loader/runtime internals

## Choose Your Path

| You want to... | Read this first |
| --- | --- |
| Build a community plugin | `API.md` sections on manifest, permissions, sandbox rules, UI, settings, storage, and network |
| Build a built-in plugin | `API.md`, then `EXAMPLES.md`, then `docs/backend/PLUGINS.md` |
| Copy a working pattern | `EXAMPLES.md` |
| Understand why a plugin will not load | `API.md` manifest/lifecycle sections and `docs/backend/PLUGINS.md` compatibility policy |
| Change plugin internals | `docs/backend/PLUGINS.md` |

## First Principles

- Every plugin has a `manifest.json` and a runtime entry file such as `index.mjs`.
- `this.app` is always present. Missing permissions throw clear runtime errors instead of giving you `undefined` APIs.
- `settings` is for user-facing configuration. `storage` is for plugin-owned state.
- Commands, views, panels, and status-bar items are removed automatically on unload. Command callbacks may return `void` or `Promise<void>` and are awaited through the activation-generation guard, so rejected or stale async commands never report success. During `onUnload()`, an explicit cleanup capability keeps only `events.off()` plus final writes authorized by the plugin's `storage`/`settings` permissions available. Shutdown invalidates queued activation work and drains or unloads it before completing. A canceled app shutdown reloads exactly the plugins that were active before preparation while ordinary writes remain blocked; restored `onLoad()` gets only a temporary, permission-checked storage/settings write facet. Partial failure stays quiesced and can be retried instead of being presented as restored.
- Community plugins run in a restricted runtime and must be self-contained JavaScript modules.
- Distributed packages use registry schema v2 and an external registry/API SHA-256 value; Junban verifies it before bounded extraction. Pre-v2 registries are not installable.

## Built-in Vs Community Plugins

| Capability | Built-in | Community |
| --- | --- | --- |
| Language/runtime | App-compiled TypeScript/React allowed | JavaScript runtime files only |
| Module loading | Host loader / native import path | Sandboxed VM with local-only `require()` |
| React UI | Supported | Not portable; prefer `structured` content |
| Node built-ins / host globals | Trusted app code | Blocked |
| Permission approval flow | Explicit activation | Explicit activation plus permission approval |

Junban now treats advanced built-in experiences like `timeblocking`, `pomodoro`, `stats`, `calendar`, `matrix`, `someday`, `completed`, `cancelled`, and `quick wins` as optional extensions instead of core-default views.

## Common Mistakes

- Using `import`, `import()`, or `import.meta` in a community plugin.
- Forgetting the `settings` permission while calling `this.settings.get()` / `this.settings.set()`.
- Putting internal state in `settings` instead of `storage`.
- Assuming local UI IDs are global. Junban namespaces them by plugin automatically.
- Assuming a plugin can reach localhost or private network hosts through `network.fetch()`.
- Starting new work from `onUnload()`; only deregistration and supported final state writes are available in that cleanup phase.

## 9+ remediation notes

Community plugins are trusted local code. Restricted mode is on by default, and enabling community plugins means the user accepts that third-party plugin code can run with local-user privileges. The current runtime is not a hard sandbox for hostile code. Direct plugin-management API clients must include the local acknowledgement field `localConfirmation: "trusted-local-plugin"` for community-plugin install, enablement/toggle, and permission approval actions. Install requests also require the exact package's 64-hex-character `sha256`; digest verification prevents unnoticed corruption/substitution relative to that metadata but does not provide publisher identity or a signature.
