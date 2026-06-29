# Changelog

All notable changes to ASF Junban are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.19] — 2026-06-29

### Changed

- Clarified Linux install/update guidance so the AppImage path is documented as the supported in-app update channel and package-manager installs are manual/admin update paths.
- Strengthened release asset verification so publishing fails when an advertised platform installer, updater artifact, updater metadata, or CLI tarball is missing.
- Added RPM guidance to the main install table and verified updater metadata contains every required platform entry before publishing.

### Fixed

- Updated the pinned `undici` override to a patched release so full dependency audits pass.
- Made CLI help/version output avoid bootstrapping storage, preventing `junban --help` from creating a SQLite database or printing backend logs before usage.
- Fixed TypeScript/Zod compatibility for plugin dependency manifests and TypeScript path aliases.
- Bundled VAD ONNX model files with the web/Tauri build so packaged voice activity detection can load its local model assets.
- Bundled the Linux AppImage media framework so packaged voice/audio features can resolve WebKit/GStreamer media components.

## [1.0.18] — 2026-06-17

### Fixed

- Recorded and displayed native updater install/relaunch errors instead of collapsing them into a generic update-check failure, including a macOS DMG install-location hint.

## [1.0.17] — 2026-06-16

### Added

- Added native tray/menu-bar actions for showing, hiding, and quitting Junban.

### Changed

- Restored the tray/menu-bar icon to the regular Junban logo PNG instead of a macOS template mask.

### Fixed

- Made close-to-background behavior consistent across desktop platforms so tray actions can restore the main window after it is closed.

## [1.0.16] — 2026-06-16

### Fixed

- Bundled the sql.js WebAssembly database asset through Vite so packaged Tauri builds load the real WASM binary instead of a root-relative fallback response.

## [1.0.15] — 2026-06-16

### Fixed

- Marked the native desktop tray/menu-bar icon as a macOS template image so it remains visible in light and dark menu bars.

## [1.0.14] — 2026-06-16

### Fixed

- Avoided probing the bare Tauri AppData directory during packaged startup so macOS filesystem scope checks only touch the database file path.

## [1.0.13] — 2026-06-15

### Added

- Added a native desktop tray/menu-bar icon that restores the main Junban window after it has been hidden.

### Fixed

- Allowed the packaged Tauri app to access its historical `AppData/ASF Junban` directory itself, fixing the macOS `forbidden path` database startup error.

## [1.0.12] — 2026-06-15

### Added

- Added a copyable in-app diagnostics log in Settings -> About and error boundaries so users can share captured frontend errors in bug reports.
- Restored CLI tarball packaging with `pnpm build:cli`, npm `bin` metadata, and a required `junban-cli.tgz` release asset.

### Changed

- macOS release builds no longer require Apple Developer signing/notarization while Junban is self-distributed for local use.
- Renamed the desktop bundle display name to `Junban` so macOS Command-Tab shows the product name without the ASF prefix.

### Fixed

- Fixed packaged Tauri runtime detection by recognizing Tauri v2 globals, preventing self-contained desktop builds from falling back to browser `/api` fetches.
- Fixed macOS window close behavior so closing the main window hides it in the background and reopening from the Dock restores focus.

## [1.0.11] — 2026-06-15

### Added

- **DevOps hardening** — graceful shutdown (SIGTERM/SIGINT) with plugin unload, uncaught exception handlers, Husky + lint-staged pre-commit hooks, `.nvmrc` for Node 22, Dependabot config, `.github/SECURITY.md` vulnerability reporting policy
- **OpenRouter model filtering** — model dropdown dynamically filters to tool-capable models only (via `supported_parameters.includes("tools")`), sorted alphabetically with clean display names
- **API key encryption** — AES-256-GCM encryption for API keys at rest
- **Plugin system** — production-ready loader, sandbox, CLI scaffolding, lifecycle tests, API docs
- **Swarm audit** — 10-round automated code quality audit with all fixes applied

### Changed

- Switched the repository release model to tag releases directly from `developer`; feature and fix work now branches from and opens pull requests into `developer`.
- Removed `.swarm/` audit artifacts and `.mcp.json` from git tracking
- Updated all README screenshots to reflect current UI state

## [1.0.0] — 2026-02-28

First stable public release after extensive sprint work, broad test coverage, and a large feature set.

### Added

- **Core task management** — CRUD, sub-tasks, recurring tasks, priorities (P1–P4), due dates with time, reminders, descriptions, comments, activity tracking
- **Natural language input** — `buy milk tomorrow 3pm p1 #groceries +shopping` parsed via chrono-node + custom grammar
- **Project & tag system** — project sections, tag colors, filtering by any combination
- **Dual storage backends** — SQLite (default, via Drizzle ORM) and Markdown files with YAML frontmatter, sharing the same `IStorage` interface
- **AI assistant** — sidebar chat with built-in tools for task/project/tag CRUD, reminders, task breakdown, duplicate detection, overcommitment checks, pattern analysis, workload detection, smart organization, energy-based scheduling, daily planning, productivity stats
- **LLM providers** — OpenAI, Anthropic, OpenRouter, Ollama, LM Studio, and OpenAI-compatible; pluggable pipeline with middleware (retry, timeout)
- **Voice I/O** — adapters for Browser Speech API, Groq (Whisper STT + PlayAI TTS), Inworld AI TTS, Whisper local STT, Kokoro local TTS (Web Worker), Piper local TTS
- **Voice call mode** — hands-free AI conversation with VAD (voice activity detection), smart endpoint detection, grace period buffering
- **Plugin system** — Obsidian-style: manifest validation, sandboxed execution, lifecycle hooks, command/panel/view registration, per-plugin settings and storage, community registry
- **Built-in Pomodoro plugin** — example plugin demonstrating the full API
- **MCP server** — tools, resources, and prompts exposed over stdio for Claude Desktop and custom AI agents
- **CLI companion** — `junban add`, `junban list`, `junban done`, `junban edit`, `junban delete`
- **Views** — Inbox, Today, Upcoming, Project, Board (Kanban), Calendar (month/week/day/agenda), Eisenhower Matrix, Stats dashboard, Completed, Cancelled, Someday, Filters & Labels, individual task pages
- **UI features** — command palette (Ctrl+K), global search, keyboard-first navigation, drag-and-drop reordering, bulk operations, focus mode, responsive mobile UI (bottom nav, drawer, FAB), markdown descriptions
- **Settings** — tabs for general preferences, appearance, features, AI, voice, plugins, templates, keyboard shortcuts, data, and about
- **Themes** — light, dark, Nord; CSS design token system with custom theme support
- **Sound effects** — Web Audio API feedback for task create/complete/delete/reminder with per-event toggles
- **Undo/redo** — full stack for task mutations with UI integration
- **Data portability** — export to JSON, CSV, Markdown; import from Todoist JSON and plain text
- **Tauri desktop app** — cross-platform (macOS, Windows, Linux) with auto-updater
- **Workload capacity bar** — Today view shows estimated time vs daily capacity
- **Project progress** — completion ring in project header, mini progress bar in sidebar

### Changed

- Rebranded from "ASF Docket" to "ASF Junban" (Sprint 23) — all identifiers, DB filenames, localStorage keys, CLI commands updated
- Replaced raw `AppServices.queries` with `IStorage` abstraction (Sprint 11) for dual-backend support
- Structured logger (`createLogger`) replaces raw `console.log` across voice subsystem

### Fixed

- Task undo-delete now preserves all fields including tags, comments, and activity
- Undo-complete clears `completedAt` timestamp
- `[BLANK_AUDIO]` from STT filtered before sending to AI
- Voice call mode prevents duplicate auto-speak via `voiceCallActiveRef`
- Markdown backend sorts YAML frontmatter keys alphabetically for git-friendly diffs

[1.0.0]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.0
[1.0.11]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.11
[1.0.12]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.12
[1.0.13]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.13
[1.0.14]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.14
[1.0.15]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.15
[1.0.16]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.16
[1.0.17]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.17
[1.0.18]: https://github.com/Artificial-Source/Junban/releases/tag/v1.0.18
