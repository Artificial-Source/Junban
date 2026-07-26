# Utilities & Configuration Documentation

This document covers two directories: `src/utils/` (shared utility modules) and `src/config/` (application configuration and constants).

---

## Utilities (`src/utils/`)

### `logger.ts`

**Path:** `src/utils/logger.ts`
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
**Purpose:** Converts hex color strings to `rgba()` CSS values. Handles shorthand (#abc), full (#aabbcc), and bare (aabbcc) formats. Returns a fallback gray on invalid input.

**Key Exports:**

- `hexToRgba(hex: string, alpha: number): string`

**Key Dependencies:** None

**Used By:** UI components (project colors, priority colors with transparency)

---

### `sounds.ts`

**Path:** `src/utils/sounds.ts`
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

### `crypto.ts` / `crypto-constants.ts`

**Path:** `src/utils/crypto.ts`, `src/utils/crypto-constants.ts`
**Purpose:** Encrypts AI provider API keys and OAuth tokens before they are saved to app settings. New writes use the `enc:v2:` envelope with AES-GCM and protected key material. Node/server runs derive from `JUNBAN_SECRET_KEY`, `JUNBAN_SECRET_KEY_FILE`, or a per-install key file under app data. Browser/Tauri direct-services runs derive from an origin-local random key. Legacy `enc:v1:` values remain readable only for migration/resave compatibility.

**Key Exports:**

- `encrypt(value: string): Promise<string>` -- returns `enc:v2:<base64url>` for non-empty secrets
- `decrypt(value: string | null | undefined): Promise<string | null>` -- reads `enc:v2`, legacy `enc:v1`, or plaintext legacy values
- `ENCRYPTION_PREFIX`, `LEGACY_ENCRYPTION_PREFIX` -- envelope markers used by tests and storage helpers

**Notes:** This is local at-rest protection for casual database inspection, not a replacement for OS keychain storage or full-disk encryption. Keep configured secret keys stable; rotating them requires re-saving provider secrets.

---

### `url-sanitizer.ts`

**Path:** `src/utils/url-sanitizer.ts`
**Purpose:** Produces privacy-safe URL representations for installer, API diagnostics, and support output by retaining origin/path while removing userinfo, query parameters, and fragments. Malformed inputs become a fixed placeholder rather than being echoed.

**Key Exports:** `sanitizeUrlForLogging(value)`, `sanitizeUrlsInTextForLogging(text)`

---

### `diagnostics.ts`

**Path:** `src/utils/diagnostics.ts`
**Purpose:** Lightweight local diagnostics for security-, storage-, migration-, plugin-, and API-relevant failures such as failed local API auth, database recovery, API response errors, and fetch/network errors. Node/server mode persists recent events to `JUNBAN_DIAGNOSTICS_PATH` or beside the resolved `DB_PATH`; browser/Tauri direct-services mode persists them in origin-local `localStorage` and includes them in the Settings > About error-log output.

**Key Exports:**

- `recordDiagnostic(source, message, details?, level?)`
- `getDiagnosticsSnapshot()`
- `clearDiagnosticsForTests()`

**Used By:** API auth middleware, storage recovery, web bootstrap, Settings > About support output, and frontend support/error logging. Network-related callers sanitize URLs before recording them, so signed query parameters and URL credentials are excluded. The frontend error log also sanitizes legacy persisted entries while loading and formatting, then rewrites the sanitized set so old userinfo, query values, and fragments cannot reappear in copied support logs. Public `/api/health` routes intentionally return only `{ ok: true }` and do not expose this diagnostics snapshot.

---

### `fsync-policy.ts`

**Path:** `src/utils/fsync-policy.ts`
**Purpose:** Central Node-only platform policy for durability handles. Directory fsync is supported on POSIX and omitted only on Windows, where Node cannot provide a usable directory handle. Ordinary-file fsync remains enabled everywhere: Windows opens a read/write sync handle for `FlushFileBuffers`, while POSIX keeps a read-only handle. The string helper serves promise-based `open`; the numeric helper serves synchronous `openSync`, retaining POSIX `O_NOFOLLOW` and selecting only Windows `O_RDWR` without `O_CREAT` or `O_TRUNC`. The pure helpers accept an optional platform for direct policy tests; callers do not duplicate `process.platform` branches.

**Key Exports:** `directoryFsyncSupported(platform?)`, `fileFsyncOpenFlag(platform?)`, `fileFsyncOpenFlags(platform?)`

**Used By:** SQLite restore/live-connection coordination, packaged desktop storage-authority/explicit-recovery, Markdown transaction commit/rollback, and Markdown-to-SQLite migration durability helpers.

---

### `desktop-server/protocol.ts` and `control-channel.ts`

**Paths:** `src/desktop-server/protocol.ts`, `src/desktop-server/control-channel.ts`
**Purpose:** Exact 1,024-byte-bounded bundled desktop-server wire protocol v2. The protocol module validates application compatibility and ready/error/recovery/control messages. The control-channel module owns the stateful stdin parser for chunked or coalesced admission/shutdown frames. A sidecar must consume the first complete exact admission line before startup effects; that line immediately and irrevocably authorizes startup across chunk boundaries. EOF/valid shutdown or invalid input before that line guarantees a clean no-op, while later shutdown is terminal and duplicate or malformed post-admission control fails closed without revoking prior authority.

**Key Exports:** `DESKTOP_SERVER_PROTOCOL_VERSION`, `DESKTOP_SERVER_ADMIT_FRAME`, protocol message parsers/writers, `createDesktopServerControlChannel`

**Used By:** packaged Node startup, Rust sidecar/recovery controllers through their exact mirrored frame/version constants, staged/unified runtime harnesses, and artifact compatibility tests. Durable storage/recovery markers deliberately use the separate protocol-1 constant in `storage-authority.ts`.

---

### `private-fs.js`

**Path:** `src/utils/private-fs.js`
**Purpose:** No-follow path validation, private mode repair, and durable same-directory atomic file replacement. Markdown transactions can provide an internal `beforeTemporaryPath` hook so each unguessable temp/prior-content sibling is durably registered as transaction-owned before creation; crash replay can then remove only authenticated touched artifacts.

---

## Configuration (`src/config/`)

### `env.ts`

**Path:** `src/config/env.ts`
**Purpose:** Zod-validated environment variable loading. Defines all configurable environment variables with defaults and type coercion.

**Key Exports:**

- `Env` -- inferred type from Zod schema
- `loadEnv(source = process.env): Env` -- parses an explicit environment source through the schema; repository Node launchers load root `.env` below shell values, while Vite supplies its own mode-aware resolved source
- `parseBooleanEnv(value, name, defaultValue): boolean` -- trims/case-normalizes only documented `true`/`false` values and rejects malformed input

**Environment Variables:**
| Variable | Type | Default | Description |
|----------|------|---------|-------------|
| `JUNBAN_PROFILE` | `"daily" \| "dev"` | `"daily"` | Storage profile used to derive default `DB_PATH`/`MARKDOWN_PATH`; repo dev scripts set `dev` automatically |
| `DB_PATH` | string | profile-specific | SQLite database file path (must be non-empty; null bytes rejected) |
| `STORAGE_MODE` | `"sqlite" \| "markdown"` | `"sqlite"` | Storage backend |
| `MARKDOWN_PATH` | string | `./tasks/` | Base directory for Markdown storage (must be non-empty; null bytes rejected) |
| `JUNBAN_MARKDOWN_PRIVATE` | boolean | `true` | Enforce private Markdown modes; only `true`/`false` accepted |
| `JUNBAN_SECRET_KEY` | string | optional | Protected key material for new `enc:v2` AI credential encryption |
| `JUNBAN_SECRET_KEY_FILE` | string | optional | File containing protected key material for new `enc:v2` encryption |
| `JUNBAN_DIAGNOSTICS_PATH` | string | optional | Optional path for the local diagnostics status file; defaults beside `DB_PATH` in Node/server mode |
| `LOG_LEVEL` | `"debug" \| "info" \| "warn" \| "error"` | `"info"` | Logging threshold |
| `PORT` | number | `5173` | Dev server port |
| `API_PORT` | number | `4822` | Standalone Hono API server port |
| `API_HOST` | string | `127.0.0.1` | Standalone API bind host |
| `API_ALLOWED_ORIGINS` | string | optional | Comma-separated extra browser origins allowed by API CORS |
| `API_ALLOWED_HOSTS` | string | optional | Comma-separated Host header names allowed for standalone API and frontend requests |
| `API_TOKEN` | string | optional | Explicit shared bearer token required for protected standalone/Vite-inline `/api` routes |
| `API_SERVE_FRONTEND` | boolean | `false` | Serve the built frontend from the Hono API server |
| `FRONTEND_DIST_PATH` | string | `./dist` | Built frontend directory when `API_SERVE_FRONTEND=true` |
| `DEFAULT_THEME` | `"light" \| "dark"` | `"light"` | Default UI theme |
| `NLP_LOCALE` | string | `"en"` | NLP locale |
| `PLUGIN_DIR` | string | `./plugins/` | Plugin directory path (must be non-empty; null bytes rejected) |
| `PLUGIN_SANDBOX` | boolean | `true` | Reserved compatibility flag; community plugins currently always use the restricted runtime |
| `PLUGIN_REGISTRY_URL` | string | optional | Local registry JSON path or public HTTPS registry URL; defaults to `sources.json` |
| `PLUGIN_MAX_SIZE_MB` | number | `10` | Maximum downloaded/compressed plugin archive size in MB (positive, up to 1024) |
| `CLI_OUTPUT_FORMAT` | `"text" \| "json"` | `"text"` | Default CLI output format |

Vite keeps shell values above `.env.<mode>.local`, `.env.<mode>`, `.env.local`, and root `.env`; `run-with-profile.mjs` therefore does not preload root `.env` for Vite or `tauri dev` children. Coordinated multi-process development resolves the same Vite stack for its Hono child, while standalone repository Node commands retain root `.env` plus shell precedence. This resolution is server configuration only: Vite exposes only `VITE_*` names to renderer modules, and `API_TOKEN` is never defined into client assets.

**Key Dependencies:** `zod`

**Used By:** `src/main.ts`, `src/bootstrap.ts`, `src/db/migrate.ts`

---

### `api-exposure.ts`

**Path:** `src/config/api-exposure.ts`
**Purpose:** Startup and request guards for the standalone Hono API server. Operation without `API_TOKEN` does not issue a credential or permit protected API use. Socket, Host/origin, and proxy-forwarding metadata are exposure inputs only and never establish identity. Non-loopback hosts additionally refuse startup without `API_TOKEN`.

**Key Exports:**

- `isLoopbackHost(host: string): boolean`
- `isLoopbackAddress(address): boolean`
- `isAllowedHostHeader(host, env): boolean`
- `validateApiExposure(env): void`

**Used By:** `src/server.ts` before services or plugins are bootstrapped.

---

### `defaults.ts`

**Path:** `src/config/defaults.ts`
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
**Purpose:** Built-in theme definitions with id, display name, and type (light/dark).

**Key Exports:**

- `Theme` -- interface: `{ id: string; name: string; type: "light" | "dark" }`
- `BUILT_IN_THEMES` -- array of three themes: Light, Dark, and Nord

**Key Dependencies:** None

**Used By:** UI settings and theme switching

## 9+ remediation notes

- API exposure config distinguishes CORS origins from Host-header validation. Every standalone request is Host-validated, including non-API paths when frontend serving is disabled. Use `API_ALLOWED_HOSTS` for accepted LAN/Tailnet/reverse-proxy hostnames and `API_ALLOWED_ORIGINS` for browser origins; neither is authentication.
- Runtime auth never follows from loopback binding or request metadata. `/api/session-token`, cookie bootstrap, `API_LOCAL_DEV_SESSION`, and `API_ALLOW_UNAUTHENTICATED_LAN` are removed; protected routes require an explicit `API_TOKEN`.
- Security-relevant boolean environment variables accept only trim/case-normalized `true` or `false`; malformed values fail configuration loading.
- Public `/api/health` routes return only `{ ok: true }`; saved diagnostics stay in authenticated UI/support flows.
- Secret encryption writes `enc:v2` using protected key material. Existing `enc:v1`/plaintext secrets are readable for migration but should be re-saved to upgrade the envelope.
