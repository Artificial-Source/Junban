# Roadmap

## v0.1 — Foundation (MVP)

Core task management without plugins. A usable task manager.

- [x] Project scaffold (package.json, tsconfig, linting, formatting)
- [x] Core infrastructure (logger, config, validation, ID generation)
- [x] Database schema and migrations (Drizzle + SQLite)
- [x] Task CRUD (create, read, update, delete, complete)
- [x] Project management (create, list, archive)
- [x] Tag system (create, assign, filter)
- [x] Priority levels (P1–P4 with sorting)
- [x] Due dates with time support
- [x] Natural language task input (chrono-node + custom grammar)
- [x] Basic React UI: inbox, today, upcoming views
- [x] Sidebar navigation
- [x] Keyboard-first navigation
- [x] Command palette (Ctrl+K)
- [x] Light/dark theme
- [x] CLI companion: `add`, `list`, `done`, `edit`, `delete` commands
- [x] Unit tests for core logic and parser
- [x] Documentation: all docs complete

## v0.2 — Polish

Refinements to the core experience before plugins.

- [x] Recurring tasks (daily, weekly, monthly, custom)
- [x] Task search and filtering (by project, tag, priority, date range)
- [x] Bulk operations (complete all, move to project, tag multiple)
- [x] Drag-and-drop task reordering
- [x] Task descriptions (longer notes below the title)
- [x] Undo/redo for task operations
- [x] Custom CSS theme support
- [x] Keyboard shortcut customization
- [x] Data export (JSON, Markdown, CSV)
- [x] Data import (Todoist JSON, plain text)

## v0.3 — AI Assistant

The conversational AI layer.

- [x] AI provider abstraction interface
- [x] OpenAI, Anthropic, OpenRouter, Ollama, LM Studio, DeepSeek, Gemini, Mistral, Kimi, DashScope, Groq, ZAI providers
- [x] AI chat panel in sidebar with SSE streaming
- [x] Chat session management and persistence
- [x] AI tool definitions (task CRUD, scheduling, reminders)
- [x] Context injection (tasks, projects, priorities, schedule)
- [x] Natural language task creation via AI
- [x] AI follow-up questions and priority suggestions
- [x] Voice input (speech-to-text → AI chat)
- [x] Voice output (text-to-speech for responses)
- [x] Bidirectional voice mode (VAD + push-to-talk)
- [x] Provider settings UI (select provider, enter API keys)
- [x] Custom AI provider plugin support (BYOM)
- [x] Dynamic model discovery (fetch from provider APIs)
- [x] Error handling with retry, timeout, graceful degradation
- [x] Pluggable LLM core (LLMPipeline, LLMExecutor, ToolRegistry)
- [x] Intelligence tools (pattern analysis, workload, smart organize, energy recommendations)
- [x] Voice provider abstraction (STT/TTS with browser, Groq, local adapters)

## v0.5 — Plugin System

The Obsidian-style plugin architecture.

- [x] Plugin manifest schema and validation
- [x] Plugin settings manager
- [x] Plugin registry search
- [x] Plugin loader (discovery, validation, loading)
- [x] Plugin lifecycle management (load, unload, enable, disable)
- [x] Restricted trusted-local plugin execution environment
- [x] Plugin API surface: task read/write, events, commands
- [x] Plugin UI extension points: sidebar panels, views, status bar
- [x] Plugin settings system (defined in manifest, managed by Junban)
- [x] Plugin-specific storage (isolated key-value store)
- [x] Community plugin registry (sources.json)
- [x] Plugin store view (browse, install, configure, remove)
- [x] Built-in example plugin (Pomodoro timer)
- [x] Plugin API documentation and examples
- [x] Plugin permission model (approve on install)

## v0.7 — Markdown Storage

Alternative storage backend for portability.

- [x] Markdown storage backend (YAML frontmatter + body)
- [x] Storage interface abstraction (SQLite and Markdown share API)
- [x] File-based project organization (one directory per project)
- [x] Storage mode switching in settings
- [x] Markdown import/export
- [x] Git-friendly file format (minimal diffs on updates)

## v1.0 — Stable Release

Production-quality task manager with a stable plugin API.

- [x] Stable Plugin API (v1 — breaking changes require major version)
- [x] Tauri desktop app packaging (macOS, Windows, Linux)
- [x] Unified packaged/served desktop SQLite authority with verified Node sidecar, one-way sql.js cutover, and fail-closed recovery
- [x] Auto-update mechanism
- [x] Performance optimization (large task lists, many plugins)
- [x] Accessibility audit (screen readers, keyboard-only use)
- [x] Comprehensive test suite (unit, component, integration)
- [x] CI/CD pipeline (lint, typecheck, test, build, release)
- [x] First batch of community plugins published
- [x] MCP server for external AI agent integration (Claude Desktop, custom agents)

## v1.1 — Timeblocking Plugin

Akiflow-inspired timeblocking as a first-class plugin. Validates plugin React rendering.

- [x] Plugin system: React component rendering (`contentType: "react"`)
- [x] Plugin system: network permission wiring
- [x] Plugin system: expanded task event bus
- [x] TimeBlock & TimeSlot data model with recurrence
- [x] Day timeline view with drag-and-drop (create, move, resize blocks)
- [x] Week timeline view with N-day support (1–7 columns)
- [x] TimeSlot containers (hold multiple tasks, progress tracking)
- [x] Split view layout (task list + timeline side-by-side)
- [x] Recurring blocks (daily, weekly, monthly)
- [x] Replan Undone Tasks (reschedule incomplete blocks)
- [x] Plugin settings (work hours, default duration, grid interval)
- [x] Keyboard shortcuts (D/W/1-7, T for today, arrows to navigate)
- [x] Focus mode integration (pin current block)

## v2 — Unified Local Platform (current source line)

The SemVer-major source line aligns the desktop, hosted browser, API, storage, plugin, backup, and release-security contracts. The immutable v2.0.0 through v2.0.7 tags were not published and have no packages. v2.0.7 run `30230788946` passed Verify, CLI, and all five unsigned native rows; Linux x64 and macOS ARM64 verified updater signatures against restored 4BCB authority, then macOS Intel failed on the ARM64-only Minisign macOS asset and both Windows rows failed when GNU tar treated Tauri `.tgz` drive-letter paths as remote hosts. Its eight internal artifacts (`8640243900`, `8640347455`, `8640446806`, `8640467169`, `8640480938`, `8640509246`, `8640515696`, and `8640516100`) are non-reusable. v2.0.8 is the first immutable public v2 release and remains current package authority: run `30257681092` published its verified 24-asset set with the restored historical 4BCB updater authority, host-neutral WASI Minisign verification, Windows-scoped GNU tar `--force-local`, checksums, SBOM, and attestations. The v2.1 line adds the combined Agent Skill, shared ToolRegistry CLI surfaces, hosted favicon branding, Tailnet authentication lockout hardening, and the release-controller root fix. v2.1.0 is **tagged/not-published** after staging list-visibility failure on run `30319396571` (zero-asset draft deleted; tag retained) and is not reused. Release-pipeline root recovery adds exact-ID `getRelease` plus bounded zero-only list visibility and a non-publishing controller preflight/rehearsal before expensive release work. **v2.1.1 is also tagged/not-published failed history** after its Linux owner-release and Intel DMG gates failed before signing or publication; the current source adds pre-tag native proof for those corrected paths. Neither failed v2.1 tag nor its internal artifacts are reused or published. v2.0.8 remains current package authority and the automatic-updater baseline until a separately planned later release. v1.0.19-to-v2 remains manual replacement installation with Complete backup/data-retention verification.

- [x] One server-owned AppData SQLite authority for packaged desktop and hosted browser clients
- [x] Safe one-way legacy sql.js cutover with backup, recovery, and downgrade protection
- [x] Explicit authenticated standalone API with typed errors and durable mutation receipts
- [x] Strict complete backup/restore with atomic replay-safe authority
- [x] Plugin registry v2 integrity and explicit trusted-local confirmation boundaries
- [x] Hosted web access, token rotation, tray lifetime, and independent login launch
- [x] Voice cancellation/privacy, calendar-day, and recurrence corrections
- [x] Immutable release controls, target-native package verification, SBOM, checksums, updater signatures, and attestations

## Future — Calendar Integrations

External calendar sync via automation connectors (no native OAuth).

- [ ] Webhook/API endpoint for time block CRUD events
- [ ] n8n / Activepieces / Pipedream connector documentation
- [ ] ICS export of time blocks
- [ ] Lock block → calendar event (public/private/busy)
- [ ] Two-way sync via automation platform (pull external events)

## Future — Optional Junban Sync

Cross-device sync service (paid, optional — like Obsidian Sync).

- [ ] Sync server architecture (ASF-hosted)
- [ ] User accounts and authentication
- [ ] End-to-end encrypted task sync
- [ ] Conflict resolution for concurrent edits
- [ ] Sync client in desktop app
- [ ] Subscription management and billing

## Future — Mobile Clients

Native mobile apps + PWA (requires Junban Sync).

- [ ] React Native iOS app
- [ ] React Native Android app
- [ ] PWA for browser-based mobile access
- [ ] Push notifications for reminders
- [ ] Mobile-optimized UI

## Future — Collaborative Web App

Full browser-based client (requires Junban Sync).

- [ ] Web client (React, same codebase where possible)
- [ ] Collaborative features (shared projects, team sync)
- [ ] Enterprise tier (SSO, admin controls, audit logs)

---

## Current Status

| Area                        | Status         | Notes                                                                                                                  |
| --------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Foundation & Infrastructure | Complete       | Core platform and project scaffolding are stable                                                                       |
| Core — Task CRUD            | Complete       | Task, project, tag, section, and recurrence flows                                                                      |
| Parser & NLP                | Complete       | Natural language task parsing is in place                                                                              |
| UI — Views & Components     | Complete       | Core desktop UI is feature-rich and mature                                                                             |
| CLI                         | Mostly done    | Core commands shipped; richer picker UX is open                                                                        |
| Plugin System               | Complete       | Trusted-local plugin platform is shipped                                                                               |
| AI Assistant                | Mature         | Multi-provider AI, voice, MCP, and more ideas                                                                          |
| Storage & Data              | Complete       | SQLite and Markdown storage plus strict complete backup/restore are supported                                          |
| Testing                     | Complete       | Broad automated coverage with green E2E baseline                                                                       |
| Hardening & Quality         | Complete       | Dogfood remediations and broad local release gates are integrated; target-native package publication is workflow-gated |
| Frontend Enhancements       | Complete       | Advanced views, polish, and mobile responsiveness                                                                      |
| QA — Bugs                   | Complete       | Known bug-fix sweep captured here is complete                                                                          |
| Documentation               | Complete       | Contributor and product docs are in place                                                                              |
| **Overall**                 | **v2 current** | **v2 is the current source line; GitHub Releases is authoritative for published packages**                             |

### What's Fully Done

- Task CRUD with subtasks, templates, recurrence, filters, priorities
- SQLite + Markdown dual storage backends
- Large React surface area across reusable components, views, hooks, and contexts
- AI assistant with multiple providers, built-in tools, OAuth support, and chat persistence
- Voice I/O: STT/TTS adapters, VAD, Web Workers, voice call mode
- Plugin system with trusted-local VM restrictions, permissions, lifecycle, registry
- Timeblocking plugin: day/week views, DnD, recurrence, AI auto-scheduling
- Motivation engine: Eat the Frog, Dopamine Menu, Task Jar, Framer Motion animations
- MCP server with tool, resource, and prompt support for external agent integration
- CLI companion with core task commands
- Tauri desktop app + verified server-owned AppData SQLite + native hosted-access/login-start authority with main-window Hosted web access Settings controls + auto-updater + global quick capture
- CI/CD pipeline (GitHub Actions) + Husky pre-commit hooks + Dependabot
- DevOps: graceful shutdown, uncaught exception handlers, `.nvmrc`, security policy
- API key encryption at rest (AES-256-GCM)
- OpenRouter dynamic model filtering (tool-capable only)
- Design token system, accessibility audit, performance optimization
- Kanban board, calendar views, matrix view, stats dashboard
- Task comments, activity tracking, daily/weekly review rituals
- Responsive mobile UI, sound effects, saved filters
- Extensive automated test coverage, including Playwright end-to-end coverage

### Ideas (need scoping)

| ID   | Item                                    | Area         |
| ---- | --------------------------------------- | ------------ |
| A-41 | Energy-aware suggestions (enhanced)     | AI Tools     |
| A-42 | Habit / recurring task intelligence     | AI Tools     |
| A-43 | Project planning from description       | AI Tools     |
| A-44 | Adaptive learning (preference tracking) | AI Tools     |
| A-48 | Plugin-contributed AI tools             | AI Tools     |
| A-18 | AI reminders via integrations           | Integrations |
| A-45 | ICS calendar export/import              | Integrations |
| L-08 | Interactive CLI task picker             | CLI          |

### Plugin Ideas

- Calendar sync via automation connectors (n8n, Activepieces, Pipedream, Make)
- CalDAV sync (Nextcloud, iCloud, Google Calendar)
- Git sync (free alternative to Junban Sync)
- WebDAV sync (self-hosted)
- Time tracking with reports
- Habit tracker with streaks
- Discord reminder bot
- Webhooks (trigger on task events)
- Email-to-task
- Browser extension (quick-add)
- Widget surfaces beyond the native tray/menu-bar icon

---

## Sprint History

Dozens of sprints completed across roughly two years of development.

| Sprint | Theme                                                                 | Tests |
| ------ | --------------------------------------------------------------------- | ----- |
| S0     | Scaffold                                                              | 171   |
| S1     | First Blood (DB wiring)                                               | 219   |
| S2     | Feel Good (polish)                                                    | 246   |
| S3     | Plugins: Foundation                                                   | 275   |
| S4     | Plugins: UI                                                           | 297   |
| S5     | AI: Foundation                                                        | 321   |
| S6     | AI: Intelligence                                                      | 333   |
| S7     | CI/CD & Release                                                       | 333   |
| S8     | Styling & Desktop App                                                 | 333   |
| S9     | Power User                                                            | 387   |
| S10    | Milestone Closure                                                     | 424   |
| S11    | Markdown Storage                                                      | 528   |
| S12    | Hardening                                                             | 528   |
| S13    | v1.0 Release                                                          | 549   |
| S14    | Design System                                                         | 549   |
| S15    | Sub-tasks & Focus Mode                                                | 574   |
| S16    | Templates & NL Queries                                                | 610   |
| S17    | AI Error Handling                                                     | 620   |
| S18    | Dynamic Model Discovery                                               | 630   |
| S19    | Reminders                                                             | 663   |
| S20    | Pluggable LLM Core                                                    | 682   |
| S21    | Voice Integration                                                     | 735   |
| S22    | AI Intelligence Tools                                                 | 772   |
| S23    | Rebrand (Docket → Junban)                                             | 772   |
| S24    | Local Voice Models                                                    | 813   |
| S25    | Project & Reminder Tools                                              | 857   |
| S26    | Inworld TTS & Mobile UI                                               | 960   |
| S27    | Settings & AI Quick Wins                                              | 960   |
| S28    | Sound Effects                                                         | 988   |
| S29    | Voice Call & Tag Tools                                                | 1018  |
| S30-31 | GitHub Issues batch                                                   | 1018+ |
| S32    | Frontend Enhancements                                                 | 1018+ |
| S33    | QA & Polish                                                           | 1773  |
| S34    | Plugin Slot System                                                    | 1773  |
| S35    | Big Features                                                          | 1774  |
| S36    | Bug Fixes                                                             | 1785  |
| S37    | Core UI Enhancements                                                  | 1796  |
| S38    | Module Decomposition (DX-01–07)                                       | 1956  |
| S39    | Plugin React Rendering                                                | 1956+ |
| S40    | Timeblocking Data Model                                               | 1956+ |
| S41    | Timeblocking Day View                                                 | 1956+ |
| S42    | Timeblocking Week View                                                | 1956+ |
| S43    | Timeblocking Polish + E2E                                             | 2146  |
| S44    | Module Decomposition II (DX-08–14)                                    | 2159  |
| S45    | Lint Cleanup                                                          | 2159  |
| S46    | Housekeeping + Global Quick Capture                                   | 2386  |
| S47    | AI Intelligence Tools (time estimation, weekly review, meeting notes) | 2386  |
| S48    | Motivation Engine (Eat the Frog, Dopamine Menu, Task Jar, animations) | 2386  |
| S49    | AI Auto-scheduling                                                    | 2386  |
| S50    | Clean Slate + 7 New Providers + OAuth                                 | 2455  |
| S51    | Module Decomposition III (DX-15–25)                                   | 2455  |
| S52    | Production Readiness + DevOps Hardening                               | 2613  |

### Known Technical Debt

1. `src/main.ts:24` — TODO: Start UI or CLI based on context (currently assumes UI)
2. E2E tests expanded (33+ Playwright spec files) — continue expanding coverage
3. No `.env` committed — only `.env.example` exists
4. ~~`auto_schedule_day` + `reschedule_day` not available in MCP~~ — Fixed: MCP server now loads plugins
