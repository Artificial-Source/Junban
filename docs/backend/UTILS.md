# Utilities & Configuration Documentation

This document covers two directories: `src/utils/` (shared utility modules) and `src/config/` (application configuration and constants).

---

## Utilities (`src/utils/`)

### `logger.ts`

**Path:** `src/utils/logger.ts`
**Lines:** 49
**Purpose:** Simple structured JSON logger with module-scoped instances. Each logger is created with a module name and outputs JSON entries with level, timestamp, module, message, and optional data fields. Log levels can be set globally at startup.

**Key Exports:**

- `LogLevel` -- type: `"debug" | "info" | "warn" | "error"`
- `setDefaultLogLevel(level: LogLevel): void` -- sets the global threshold (called once at startup)
- `createLogger(module: string, level?: LogLevel)` -- creates a scoped logger with `.debug()`, `.info()`, `.warn()`, `.error()` methods
- `Logger` -- the return type of `createLogger`

**Key Dependencies:** None

**Used By:** Nearly every module in the project. Created at module scope with `const logger = createLogger("module-name")`.

**Example Output:**

```json
{
  "level": "info",
  "time": "2026-02-20T12:00:00.000Z",
  "module": "tasks",
  "msg": "Task created",
  "id": "abc123",
  "title": "Buy milk"
}
```

---

### `ids.ts`

**Path:** `src/utils/ids.ts`
**Lines:** 12
**Purpose:** Generates unique 21-character URL-safe IDs using the Web Crypto API. Similar to nanoid but with no external dependency.

**Key Exports:**

- `generateId(): string` -- returns a 21-char ID from the alphabet `0-9A-Za-z_-`

**Key Dependencies:** `crypto.getRandomValues` (Web Crypto API, available in both Node.js and browsers)

**Used By:** `src/core/tasks.ts`, `src/core/projects.ts`, `src/core/tags.ts`, `src/core/templates.ts`, `src/ai/chat.ts`

---

### `safe-id.ts`

**Path:** `src/utils/safe-id.ts`
**Purpose:** Shared validation for IDs that are used as URL-safe path segments. Accepts only `A-Z`, `a-z`, `0-9`, `_`, and `-`, with a 1-128 character length limit.

**Key Exports:**

- `SAFE_ID_SEGMENT_RE` -- regular expression for safe ID path segments
- `isSafeIdSegment(value: string): boolean` -- returns whether a value is safe as a single path segment
- `getSafeIdSegmentDescription(label?: string): string` -- consistent validation message helper

**Used By:** Markdown storage path-safety helpers and API route ID validation.

---

### `dates.ts`

**Path:** `src/utils/dates.ts`
**Lines:** 33
**Purpose:** Basic date utility functions for checking if a date is today, overdue, formatting dates, and getting today's start/end boundaries.

**Key Exports:**

- `isToday(dateStr: string): boolean`
- `isOverdue(dateStr: string): boolean`
- `formatDate(dateStr: string, includeTime?: boolean): string`
- `todayStart(): string` -- ISO string for start of today (00:00:00.000)
- `todayEnd(): string` -- ISO string for end of today (23:59:59.999)

**Key Dependencies:** None

**Used By:** UI components

---

### `format-date.ts`

**Path:** `src/utils/format-date.ts`
**Lines:** 65
**Purpose:** Advanced date formatting with four modes: relative (Today, Tomorrow, Yesterday, weekday name, or short date), short (Feb 20, 2026), long (February 20, 2026), and ISO (2026-02-20). Also provides time formatting in 12h or 24h modes.

**Key Exports:**

- `formatTaskDate(isoDate: string, format: "relative" | "short" | "long" | "iso"): string`
- `formatTaskTime(isoDate: string, timeFormat: "12h" | "24h"): string`

**Key Dependencies:** None

**Used By:** UI components (task display, date pickers)

---

### `tauri.ts`

**Path:** `src/utils/tauri.ts`
**Purpose:** Detects whether the app is running inside a Tauri WebView by checking Tauri v2's `globalThis.isTauri` flag plus legacy `__TAURI__` and `__TAURI_INTERNALS__` globals.

**Key Exports:**

- `isTauri(): boolean`

**Key Dependencies:** None

**Used By:** UI initialization code to determine bootstrap path (web vs. desktop)

---

### `color.ts`

**Path:** `src/utils/color.ts`
**Lines:** 27
**Purpose:** Converts hex color strings to `rgba()` CSS values. Handles shorthand (#abc), full (#aabbcc), and bare (aabbcc) formats. Returns a fallback gray on invalid input.

**Key Exports:**

- `hexToRgba(hex: string, alpha: number): string`

**Key Dependencies:** None

**Used By:** UI components (project colors, priority colors with transparency)

---

### `sounds.ts`

**Path:** `src/utils/sounds.ts`
**Lines:** 86
**Purpose:** Procedural UI sound effects using the Web Audio API. Each sound event has a unique musical signature synthesized at runtime -- no audio files needed. Supports volume control and lazy AudioContext initialization.

**Key Exports:**

- `SoundEvent` -- type: `"complete" | "create" | "delete" | "reminder"`
- `playSound(event: SoundEvent, volume: number): Promise<void>`
- `previewSound(event: SoundEvent, volume: number): Promise<void>`
- `_resetAudioContext(): void` -- for testing only

**Sound Signatures:**
| Event | Notes | Character |
|-------|-------|-----------|
| complete | C5 -> G5 (ascending fifth) | "success" |
| create | A4 triangle (short tick) | "acknowledged" |
| delete | A4 -> E4 (descending fourth) | "going away" |
| reminder | D5+G5 chord x2 pulses | "attention" |

**Key Dependencies:** Web Audio API (`AudioContext`, `OscillatorNode`, `GainNode`)

**Used By:** UI components (task interactions, reminders)

---

## Configuration (`src/config/`)

### `env.ts`

**Path:** `src/config/env.ts`
**Lines:** 25
**Purpose:** Zod-validated environment variable loading. Defines all configurable environment variables with defaults and type coercion.

**Key Exports:**

- `Env` -- inferred type from Zod schema
- `loadEnv(): Env` -- parses `process.env` through the schema

**Environment Variables:**
| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `DB_PATH` | string | `./data/junban.db` | SQLite database file path (must be non-empty; null bytes rejected) |
| `STORAGE_MODE` | `"sqlite" \| "markdown"` | `"sqlite"` | Storage backend |
| `MARKDOWN_PATH` | string | `./tasks/` | Base directory for Markdown storage (must be non-empty; null bytes rejected) |
| `LOG_LEVEL` | `"debug" \| "info" \| "warn" \| "error"` | `"info"` | Logging threshold |
| `PORT` | number | `5173` | Dev server port |
| `API_PORT` | number | `4822` | Standalone Hono API server port |
| `API_HOST` | string | `127.0.0.1` | Standalone API bind host |
| `API_ALLOWED_ORIGINS` | string | optional | Comma-separated extra browser origins allowed by API CORS |
| `API_TOKEN` | string | optional | Shared bearer token for `/api` routes except `/api/health` |
| `API_ALLOW_UNAUTHENTICATED_LAN` | boolean | `false` | Explicit danger override for non-loopback API binds without `API_TOKEN` |
| `API_SERVE_FRONTEND` | boolean | `false` | Serve the built frontend from the Hono API server |
| `FRONTEND_DIST_PATH` | string | `./dist` | Built frontend directory when `API_SERVE_FRONTEND=true` |
| `DEFAULT_THEME` | `"light" \| "dark"` | `"light"` | Default UI theme |
| `NLP_LOCALE` | string | `"en"` | NLP locale |
| `PLUGIN_DIR` | string | `./plugins/` | Plugin directory path (must be non-empty; null bytes rejected) |
| `PLUGIN_SANDBOX` | boolean | `true` | Reserved compatibility flag; community plugins currently always use the restricted runtime |
| `PLUGIN_REGISTRY_URL` | string | optional | Remote plugin registry URL |
| `PLUGIN_MAX_SIZE_MB` | number | `10` | Max plugin archive size |
| `CLI_OUTPUT_FORMAT` | `"text" \| "json"` | `"text"` | Default CLI output format |

**Key Dependencies:** `zod`

**Used By:** `src/main.ts`, `src/bootstrap.ts`, `src/db/migrate.ts`

---

### `api-exposure.ts`

**Path:** `src/config/api-exposure.ts`
**Purpose:** Startup guard for the standalone Hono API server. It allows loopback binds without a token, but refuses non-loopback hosts unless `API_TOKEN` is set or `API_ALLOW_UNAUTHENTICATED_LAN=true` explicitly acknowledges the risk.

**Key Exports:**

- `isLoopbackHost(host: string): boolean`
- `validateApiExposure(env): void`

**Used By:** `src/server.ts` before services or plugins are bootstrapped.

---

### `defaults.ts`

**Path:** `src/config/defaults.ts`
**Lines:** 25
**Purpose:** Application-wide constants and default values: priority definitions (label, value, color), task statuses, project color palette, and UI constants.

**Key Exports:**

- `PRIORITIES` -- `{ P1: { value: 1, label: "P1", color: "#ef4444" }, P2: {...}, P3: {...}, P4: {...} }`
- `TASK_STATUSES` -- `["pending", "completed", "cancelled"]`
- `DEFAULT_PROJECT_COLORS` -- array of 8 hex colors
- `COMMAND_PALETTE_HOTKEY` -- `"Ctrl+K"`
- `MAX_TASK_TITLE_LENGTH` -- `500`
- `MAX_DESCRIPTION_LENGTH` -- `10000`

**Key Dependencies:** None

**Used By:** `src/core/priorities.ts`, UI components

---

### `themes.ts`

**Path:** `src/config/themes.ts`
**Lines:** 13
**Purpose:** Built-in theme definitions with id, display name, and type (light/dark).

**Key Exports:**

- `Theme` -- interface: `{ id: string; name: string; type: "light" | "dark" }`
- `BUILT_IN_THEMES` -- array of three themes: Light, Dark, and Nord

**Key Dependencies:** None

**Used By:** UI settings and theme switching
