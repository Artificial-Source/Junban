# Frontend Hooks Reference

> Every custom hook in `src/ui/hooks/` and view-specific hooks in `src/ui/views/`.

---

## useRouting.ts

- **Path:** `src/ui/hooks/useRouting.ts`
- **Purpose:** Hash-based client-side routing. Parses the URL hash into a structured `RouteState` object and provides navigation functions. Supports focus mode and compatibility aliases for advanced built-in views that now live behind plugin routes.
- **Key Exports:** `useRouting`, `View` (type)
- **Return Value:**
  - `currentView: View` -- current view state
  - `selectedProjectId: string | null`
  - `selectedRouteTaskId: string | null`
  - `selectedPluginViewId: string | null`
  - `settingsTab: SettingsTab` -- current settings tab (managed via ref)
  - `focusModeOpen: boolean`
  - `setFocusModeOpen: Dispatch<SetStateAction<boolean>>`
  - `handleNavigate: (view: string, id?: string) => void` -- change view
  - `navigationIsBlocked: () => boolean` -- synchronously ask every registered admission guard; `App` uses this for selected-task replacement as well as routes
  - `registerNavigationBlocker: (blocker: () => boolean) => () => void` -- register one synchronous pending guard and receive its exact unregister callback
  - `openSettingsTab: (tab: SettingsTab) => void` -- open a specific settings tab
- **View Type:** Union of view states including `inbox`, `today`, `upcoming`, `project` (with `projectId`), `task` (with `taskId`), `plugin-view` (with `viewId`), `filters-labels`, and `ai-chat`
- **Key Dependencies:** `window.location.hash`, `hashchange` and `popstate` event listeners, `useGeneralSettings` (for `start_view` setting)
- **Used By:** `App.tsx`
- **Notes:** Parses hash routes like `#/inbox`, `#/project/abc123`, `#/task/xyz`, `#/plugin-view/calendar%3Acalendar`, and `#/inbox?focus=1`. Legacy hashes such as `#/calendar`, `#/stats`, `#/completed`, `#/cancelled`, `#/someday`, `#/matrix`, and `#/dopamine-menu` are rewritten to their matching built-in plugin views so existing links keep working after those features moved out of the core sidebar. Uses `pushState`/`replaceState` with hash for navigation. `startView` from SettingsContext determines the default route. Old `#/settings` and `#/plugin-store` routes redirect to `inbox` (settings is now a modal, plugin store is inside Settings > Extensions). Focus mode is tracked as a `?focus=1` query parameter. Uses a `navigationKey` ref to decide between push and replace when the hash changes. Every registered workflow blocker is checked for programmatic navigation, `popstate`, and `hashchange`; any `true` result blocks navigation. Registrations coexist in an identity-owned registry, and each returned cleanup removes only that registration even when cleanup is out of order or the same callback was registered more than once. This lets Focus Mode overlap Task Page or Task Details without replacing their pending-save guards. Blocked history movement restores the last accepted hash instead of unmounting a pending route workflow.

---

## useBeforeUnloadGuard.ts

- **Path:** `src/ui/hooks/useBeforeUnloadGuard.ts`
- **Purpose:** Installs the browser-native leave prompt while an owning task workflow has an unresolved mutation.
- **Key Exports:** `useBeforeUnloadGuard`
- **Notes:** The hook calls `preventDefault()` and sets the legacy `returnValue` signal on `beforeunload`; browsers own the prompt wording. It removes the listener as soon as the pending flag settles and is used by Task Page, Task Details, Daily Planning/Review, and the app-lifetime bulk coordinator, not as a replacement for their in-app routing/dismissal guards.

---

## useTaskHandlers.ts

- **Path:** `src/ui/hooks/useTaskHandlers.ts`
- **Purpose:** Task CRUD handler functions that wrap TaskContext dispatch with API calls and sound effects. Also manages selected task state for the detail panel.
- **Key Exports:** `useTaskHandlers`
- **Params:**
  - `selectedProjectId: string | null` -- the currently active project (used as default for new tasks and subtasks)
- **Return Value:**
  - `selectedTaskId: string | null`
  - `setSelectedTaskId: Dispatch<SetStateAction<string | null>>`
  - `selectedTask: Task | undefined` -- the full task object for the selected ID
  - `handleCreateTask: (parsed, mutation?: { idempotencyKey? }) => Promise<TaskMutationOutcome<Task>>`
  - `handleToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>`
  - `handleSelectTask: (id: string) => void`
  - `handleCloseDetail: () => void`
  - `handleUpdateTask: (id: string, input) => Promise<TaskMutationOutcome<Task>>`
  - `handleDeleteTask: (id: string) => Promise<TaskMutationOutcome<void>>`
  - `handleUpdateDueDate: (taskId: string, dueDate: string | null) => Promise<TaskMutationOutcome<Task>>`
  - `handleAddSubtask: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>`
  - `handleIndent: (id: string) => Promise<TaskMutationOutcome<Task>>`
  - `handleOutdent: (id: string) => Promise<TaskMutationOutcome<Task>>`
  - `handleReorder: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>`
- **Key Dependencies:** `useTaskContext`, `useUndoContext`, `requireTaskMutationApplied`, `useSoundEffect`, and direct task APIs for indent/outdent/reorder/relation snapshots
- **Used By:** `App.tsx` (provides handlers to all views)
- **Notes:** Undo command execution still rejects failed outcomes internally so false undo entries are never recorded, but each public UI handler captures and returns the canonical `TaskMutationOutcome` to its leaf owner. Sounds, selection/detail clearing, navigation, and celebration occur only after an applied result. Pending persistence is applied but never described as durable or repeated. `handleCreateTask` retains keyed canonical input for exact retry. Direct indent/outdent/reorder return typed outcomes and always reconcile with `refreshTasks` on success or failure instead of silently swallowing or leaving speculative order. `handleToggleTask` on an already-completed row first attempts an exact reversal through the retained completion action/receipt: a completed task's completion action is retained keyed by every changed task ID in its `TaskCompletionDelta`, so toggling it back calls `UndoManager.undoAction` on that exact entry. Concurrent execution or recovery replay of the same retained action joins one in-flight `perform()`; an ambiguous completion outcome replays the same completion key before attempting that exact undo. This reverses only that completion, preserving unrelated newer undo history, and moves the action to redo only after its undo succeeds. If the retained action has aged out, was already undone, or is unavailable after reload, the handler falls back to a source-only reopen (an update that clears `completedAt`/sets status to pending) and never guesses at or deletes generated recurrence state, preserving generated occurrences. When no UI-owned exact authority survives, the source-only path is the safe fallback. The completion action's scoped API also captures the undo outcome so the handler can select the single task's result from the multi-task completion delta.

---

## useKeyboardNavigation.ts

- **Path:** `src/ui/hooks/useKeyboardNavigation.ts` (72 lines)
- **Purpose:** Vim-style keyboard navigation for task lists. Supports j/k (up/down), Enter (select/open), and Escape (close/deselect).
- **Key Exports:** `useKeyboardNavigation`
- **Params:** (options object)
  - `tasks: Task[]`
  - `selectedTaskId: string | null`
  - `onSelect: (id: string) => void`
  - `onOpen: (id: string) => void`
  - `onClose: () => void`
  - `enabled: boolean`
- **Return Value:** None (registers global `keydown` listener as side effect)
- **Key Dependencies:** None
- **Used By:** `App.tsx`
- **Notes:** Only active when no input/textarea/select has focus and `enabled` is true. `j` moves to next task, `k` moves to previous. `Enter` opens the selected task via `onOpen`. `Escape` calls `onClose`. If no task is selected and `j` is pressed, selects the first task.

---

## useMultiSelect.ts

- **Path:** `src/ui/hooks/useMultiSelect.ts` (53 lines)
- **Purpose:** Multi-task selection with Ctrl/Meta (toggle individual), Shift (range select), and plain click (single select) support.
- **Key Exports:** `useMultiSelect`
- **Params:**
  - `orderedIds: string[]` -- ordered array of task IDs (used for range selection)
- **Return Value:**
  - `selectedIds: Set<string>` -- set of selected task IDs
  - `handleMultiSelect: (id: string, event: { ctrlKey, metaKey, shiftKey }) => void`
  - `clearSelection: () => void`
  - `selectAll: () => void` -- selects all IDs in `orderedIds`
- **Key Dependencies:** None
- **Used By:** `App.tsx`
- **Notes:** Ctrl/Meta+click toggles a single task in/out of selection. Shift+click selects a range from the last-clicked task to the current one. Plain click (without modifier) replaces the selection with just the clicked task. Uses a `lastClickedId` ref to track the anchor point for range selection.

---

## useBulkActions.ts

- **Path:** `src/ui/hooks/useBulkActions.ts`
- **Purpose:** Bulk task operations on multi-selected tasks.
- **Key Exports:** `useBulkActions`
- **Params:**
  - `multiSelectedIds: Set<string>`
  - `clearSelection: () => void`
- **Return Value:**
  - `handleBulkComplete: () => Promise<TaskMutationOutcome<Task[]>>`
  - `handleBulkDelete: () => Promise<TaskMutationOutcome<void>>`
  - `handleBulkMoveToProject: (projectId: string | null) => Promise<TaskMutationOutcome<Task[]>>`
  - `handleBulkAddTag: (tag: string) => Promise<TaskMutationOutcome<Task[]>>`
  - `bulkMutationPending`, `isBulkMutationPending()` -- rendered and synchronous-ref forms of the app-lifetime admission lock
  - `bulkActionRecovery`, `retryBulkAction()` -- exact retained failure/action identity used by the bar or shared recovery host after remount
- **Key Dependencies:** `useTaskContext`, `useUndoContext`, `requireTaskMutationApplied`, and `useSoundEffect`
- **Used By:** `App.tsx` (passed to `BulkActionBar`)
- **Notes:** The hook owns complete/delete/move/tag attempts above the transient bar. Selection clearing and complete/delete sounds happen only after every required mutation is semantically applied; a failed outcome retains selection and the exact retry closure/idempotency identity across navigation or bar remount. Retry keeps its recovery control rendered and disabled until settlement. Known committed-persistence-pending actions count as applied and are never reissued; focus metadata lets AppLayout restore a surviving selected task only when that operation leaves it in the current view. `handleBulkAddTag` appends per-task tags without replacing existing tags; a partial loop failure resumes from its retained index.

---

## useAppShortcuts.ts

- **Path:** `src/ui/hooks/useAppShortcuts.ts` (88 lines)
- **Purpose:** Registers global keyboard shortcuts with the ShortcutManager singleton. Loads custom keybindings from app settings.
- **Key Exports:** `useAppShortcuts`
- **Params:**
  - `setCommandPaletteOpen: Dispatch<SetStateAction<boolean>>`
  - `undo: () => void`
  - `redo: () => void`
  - `setSearchOpen?: Dispatch<SetStateAction<boolean>>` -- optional
  - `setFocusModeOpen?: Dispatch<SetStateAction<boolean>>` -- optional
  - `setQuickAddOpen?: Dispatch<SetStateAction<boolean>>` -- optional
  - `enabled?: boolean` -- suspend global shortcut registration/dispatch while an owning modal handles keyboard navigation
- **Return Value:** None (registers shortcuts as side effect)
- **Registered Shortcuts:**
  - `Ctrl+K` -- Toggle command palette
  - `Ctrl+Shift+D` -- Toggle dark mode (via `themeManager.toggle()`)
  - `Ctrl+Z` -- Undo
  - `Ctrl+Shift+Z` -- Redo
  - `Ctrl+F` -- Toggle search (if `setSearchOpen` provided)
  - `Ctrl+Shift+F` -- Enter focus mode (if `setFocusModeOpen` provided)
  - `Q` -- Quick add task (if `setQuickAddOpen` provided)
  - `Ctrl+N` -- Quick add task (if `setQuickAddOpen` provided)
- **Key Dependencies:** `shortcutManager` singleton, `themeManager`, `api` (getAppSetting for custom bindings)
- **Used By:** `App.tsx`
- **Notes:** Registers only while `enabled` is true and unregisters through the global `keydown` listener cleanup. `App` disables both this hook and list-level Vim navigation whenever Task Details is open, leaving Escape and j/k task switching to the modal's guarded owner. On mount, it loads custom keybindings from the `keyboard_shortcuts` app setting after a short startup delay to avoid contending with initial render work. The ShortcutManager handles conflict detection and rebinding. Quick-add has two bindings: `Q` (for quick access when not in an input) and `Ctrl+N` (standard shortcut).

---

## useAppCommands.ts

- **Path:** `src/ui/hooks/useAppCommands.ts` (130 lines)
- **Purpose:** Builds the command palette command list from all available actions (navigation, settings tabs, theme, AI, focus mode, templates, projects, plugins).
- **Key Exports:** `useAppCommands`
- **Params:**
  - `handleNavigate: (view: string, id?: string) => void`
  - `openSettingsTab: (tab: SettingsTab) => void`
  - `setFocusModeOpen: Dispatch<SetStateAction<boolean>>`
  - `setTemplateSelectorOpen: Dispatch<SetStateAction<boolean>>`
  - `projects: Project[]`
  - `pluginCommands: PluginCommandInfo[]`
  - `executeCommand: (id: string) => Promise<void>`
  - `setQuickAddOpen?: Dispatch<SetStateAction<boolean>>` -- optional
- **Return Value:** `Array<{ id, name, callback }>` -- memoized command objects; plugin callbacks return the execution promise so the palette can await and contain failures
- **Key Dependencies:** `themeManager`
- **Used By:** `App.tsx` (passed to `CommandPalette`)
- **Notes:** Commands include: Go to Inbox/Today/Upcoming/Filters & Labels, Go to Settings (individual tabs like essentials, appearance, advanced, AI, extensions, templates, keyboard, data, about), Go to Extensions, Toggle Dark Mode, Switch to Light/Dark Theme, Toggle AI Chat, Enter Focus Mode, Quick Add Task, Create Task from Template, Go to Project (one per project), and all registered plugin commands. Plugin commands are dynamically added from the `pluginCommands` array.

---

## Tauri desktop hooks

- **Paths:** `src/ui/hooks/useGlobalShortcut.ts`, `src/ui/hooks/useQuickCaptureWindow.ts`, `src/ui/hooks/useQuickCaptureReceiver.ts`
- **Purpose:** Desktop-only helpers for registering system-wide shortcuts, showing the quick-capture window, and receiving its versioned task requests in the main webview.
- **Key Exports:** `useGlobalShortcut`, `useQuickCaptureWindow`, `useQuickCaptureReceiver`
- **Notes:** These hooks no-op outside Tauri. `useQuickCaptureWindow` creates the `quick-capture` webview lazily on first use, with enough height for accessible recovery feedback, then centers, shows, and focuses it on later shortcut triggers. Native close hides rather than destroys that webview, preserving unresolved renderer state. `useQuickCaptureReceiver` strictly validates bounded request payloads, converts wire dates only after validation, calls the typed create handler with the request ID as `idempotencyKey`, awaits its durable/pending/failed outcome, and emits only a correlated targeted acknowledgement back to `quick-capture`. An explicit pending-save check traverses this same receiver with the exact original ID and payload, so the application mutation layer can retry persistence/replay a retained durable value without another domain create; duplicate in-flight checks join. Changed-payload reuse conflicts, and terminal unknown/unverifiable outcomes are never promoted to retryable unless their typed mutation outcome explicitly guarantees replay safety. A malformed request never reaches domain mutation; safe rejection text and acknowledgements never contain task content or internal errors. Async listener registration is fenced so a registration resolving after cleanup immediately unlistens, including StrictMode setup/cleanup cycles.

---

## useIsMobile.ts

- **Path:** `src/ui/hooks/useIsMobile.ts` (20 lines)
- **Purpose:** Detects mobile viewport using `matchMedia` for `max-width: 767px`.
- **Key Exports:** `useIsMobile`
- **Return Value:** `boolean` -- true if viewport is 767px or narrower
- **Key Dependencies:** `window.matchMedia`
- **Used By:** `App.tsx` (switches between desktop and mobile layouts)
- **Notes:** Listens for `change` events on the media query so it updates in real time when the window is resized. Uses lazy initializer in `useState` to handle SSR (returns `false` if `window` is undefined).

---

## useSoundEffect.ts

- **Path:** `src/ui/hooks/useSoundEffect.ts` (31 lines)
- **Purpose:** Provides a function to play sound effects for task events, respecting user sound settings.
- **Key Exports:** `useSoundEffect`
- **Return Value:** `(event: SoundEvent) => void` -- play a sound for the given event
- **Supported Events:** `complete`, `create`, `delete`, `reminder`
- **Key Dependencies:** `useGeneralSettings`, `playSoundRaw` from `utils/sounds.js`
- **Used By:** `useTaskHandlers.ts`, `useBulkActions.ts`
- **Notes:** Checks `sound_enabled` global toggle and per-event toggles (`sound_complete`, `sound_create`, `sound_delete`, `sound_reminder`) before playing. Reads `sound_volume` setting and converts to 0-1 scale. Errors from `playSoundRaw` are silently caught.

---

## useReminders.ts

- **Path:** `src/ui/hooks/useReminders.ts`
- **Purpose:** Owns one durable reminder delivery client: global lease acquisition/renewal/release, bounded due claims, current-task stale checks, channel delivery, and delivered/failed acknowledgements.
- **Key Exports:** `useReminders`, `createReminderOwnerId`, `ReminderDeliverySettings`, `ReminderTask`
- **Params:** (options object)
  - `refreshSettings(): Promise<{ system, toast, sound, soundVolume? }>` -- obtains one fresh validated persisted snapshot for each claim/delivery batch
  - `onToast(task)` -- accessible in-app reminder callback; resolves after queue submission succeeds and must not wait for the user's later toast action
  - `onSound(batchSettings)` -- awaitable reminder playback for the exact batch snapshot; rejection is a failed sound channel
  - `onFeedback?(message)` -- accessible denied/unavailable/retry feedback without a success claim
  - `enabled?: boolean` -- whether the worker is active (default: `true`)
- **Return Value:** None (side effect only)
- **Key Dependencies:** typed reminder UI API, `getTask`, native reminder bridge, diagnostics
- **Used By:** `App.tsx`
- **Notes:** `enabled` is gated by `SettingsContext.authoritativeSettings`, so UI defaults never authorize claims. Before every claim/delivery batch the worker refreshes persisted settings; a failed or superseded refresh pauses that batch, while its exact returned channel/volume snapshot remains fixed for all occurrences in a successful batch. One bounded owner ID receives a 90-second backend lease and renews every 30 seconds. The server-authored relative TTL is charged against both request-start wall elapsed time and active `performance.now()` elapsed time, so a response installs only its remaining dual-clock budget; TTL exhaustion or backward wall movement invalidates local authority without comparing server and client wall timestamps. A renewal response also cannot revive a prior local generation that expired while the backend request was in flight; the worker fails closed and reacquires authoritatively. Native heartbeat, visible/online/page resume, and native shutdown cancellation synchronously invalidate stale generations and must reacquire or authoritatively renew before another effect; startup and the 30-second fallback also trigger checks. Duplicate signals coalesce without overlapping claims. Every mutation uses the canonical `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>` identity from `generateOperationIdentity()` rather than a local sequence counter; issued-at may be no more than five minutes ahead of the server clock. Hono, Vite, and direct adapters reject blank, duplicate/comma-coalesced, malformed/versioned, control-character, oversized, and future keys. Hono/Vite parse the bounded body and JSON before key policy, while direct mode validates operation input first. Header-policy failures use `Invalid Idempotency-Key header`; grammar/version/nonce/clock failures use `Idempotency-Key must be a valid Junban versioned operation identity`. Successful payloads are runtime-validated before the hook accepts them. Lease loss or unmount invalidates stale async continuations after every awaited boundary, and backend expiry remains authoritative. Acquire and renew identities are retained in refs across ambiguous retries: a lost request, rejected/transport-failure response, or malformed-2xx payload keeps the exact key for replay. A received-but-locally-stale acquire/renew response settles that request and rotates its key, but withholds local authority until a fresh authoritative round trip succeeds. Lost claim responses reuse one logical key. A current pending task with exactly the claimed reminder timestamp is required before channels run. Native/web, toast, and awaitable sound run independently; only successful channels are acknowledged, no-success outcomes fail/retry, and all-disabled records `suppressed`. Once any channel accepts, stable in-memory state retries delivered acknowledgement only and never repeats channels in that process. Native preparation pauses triggers, drains through acknowledgement, and durably releases the lease. An ambiguous release keeps the same identity and cancellation remains paused until replay returns an unambiguous result; only then may the owner reacquire, and a later shutdown receives a fresh release identity. No renderer mutation clears `remindAt`; backend delivered acknowledgement owns conditional stale-time clearing.

---

## useVAD.ts

- **Path:** `src/ui/hooks/useVAD.ts` (203 lines)
- **Purpose:** Voice Activity Detection for hands-free voice input. Manages the `@ricky0123/vad-web` `MicVAD` instance with optional smart endpoint grace period.
- **Key Exports:** `useVAD`
- **Params:** (options object)
  - `onSpeechStart?: () => void`
  - `onSpeechEnd?: (audio: Blob) => void` -- receives a WAV Blob of the recorded speech
  - `enabled: boolean` -- auto-starts/stops VAD when toggled
  - `deviceId?: string` -- microphone device ID for `additionalAudioConstraints`
  - `smartEndpoint?: boolean` -- enable smart endpoint detection (buffer audio during pauses, default: `false`)
  - `gracePeriodMs?: number` -- grace period in ms to wait after speech ends before finalizing (default: `1500`)
- **Return Value:**
  - `isListening: boolean`
  - `isSpeaking: boolean`
  - `start: () => Promise<void>`
  - `stop: () => void`
  - `isSupported: boolean` -- false if VAD initialization fails
  - `isInGracePeriod: boolean` -- true when in grace period (user paused but may continue)
  - `gracePeriodProgress: number` -- 0 to 1, animated via `requestAnimationFrame`
- **Key Dependencies:** `@ricky0123/vad-web` (MicVAD, dynamically imported), `float32ToWav` from `ai/voice/audio-utils.js`
- **Used By:** `AIChatPanel.tsx`
- **Notes:** Smart endpoint: when speech ends, starts a grace period timer. If speech resumes within the grace period, the timer cancels and audio continues buffering. If the grace period expires, all buffered `Float32Array` chunks are concatenated, converted to a 16kHz WAV Blob via `float32ToWav`, and delivered to `onSpeechEnd`. Without smart endpoint, each speech segment is immediately converted and delivered. VAD is auto-started/stopped when `enabled` changes. On stop, any buffered audio is flushed before destroying the VAD instance.

---

## useVoiceCall.ts

- **Path:** `src/ui/hooks/useVoiceCall.ts` (198 lines)
- **Purpose:** Orchestrates the voice call state machine: idle -> greeting -> listening -> processing -> speaking -> listening (loop). Coordinates VAD, STT, TTS, and AI chat.
- **Key Exports:** `useVoiceCall`, `CallState` (type), `UseVoiceCallOptions` (interface), `UseVoiceCallReturn` (interface)
- **Params:** (options object)
  - `speak: (text: string) => Promise<void>` -- TTS speak function from VoiceContext
  - `cancelSpeech: () => void` -- TTS cancel function from VoiceContext
  - `isSpeaking: boolean` -- whether TTS is currently speaking
  - `isStreaming: boolean` -- whether the AI is currently streaming a response
  - `messages: { role: string; content: string; isError?: boolean }[]` -- current chat messages
  - `ttsAvailable: boolean` -- whether TTS is enabled and a provider is available
  - `setVoiceCallMode: (active: boolean) => void` -- callback to set voice call mode on AIContext
- **Return Value:**
  - `callState: CallState` -- current state (`idle` | `greeting` | `listening` | `processing` | `speaking`)
  - `isCallActive: boolean` -- true when `callState !== "idle"`
  - `callDuration: number` -- call duration in seconds
  - `startCall: () => void`
  - `endCall: () => void`
  - `vadEnabled: boolean` -- true only when `callState === "listening"`
- **CallState Flow:**
  1. `idle` -- not in a call
  2. `greeting` -- AI sends initial greeting ("Hey! What can I help you with today?") via TTS
  3. `listening` -- VAD active, waiting for user speech
  4. `processing` -- speech ended, STT transcription in progress, then AI processing (triggered when `isStreaming` goes true while listening)
  5. `speaking` -- AI response being spoken via TTS (triggered when `isStreaming` goes false while processing)
  6. Back to `listening` when TTS finishes
- **Key Dependencies:** None (orchestration only; VAD/STT/TTS/AI are provided via props)
- **Used By:** `AIChatPanel.tsx`
- **Notes:** Duration timer ticks every second while active. State transitions are logged to console for debugging. If TTS is unavailable, greeting is skipped and goes directly to listening. If TTS fails during speaking, falls back to listening. `endCall` cancels any in-progress speech. VAD is only enabled during `listening` state to prevent interruption handling complexity.

---

## useFocusTrap.ts

- **Path:** `src/ui/hooks/useFocusTrap.ts`
- **Purpose:** Custom focus trap hook for modals and drawers. Saves the previously focused element on activation, focuses the preferred enabled child or a stable container fallback, traps Tab/Shift+Tab within the exact topmost container, and restores focus on deactivation.
- **Key Exports:** `useFocusTrap`
- **Params:**
  - `containerRef: RefObject<HTMLElement | null>` -- ref to the container element to trap focus within
  - `active: boolean` -- whether the trap is active
- **Return Value:** None (side effect only)
- **Key Dependencies:** `RecoveryNoticeContext.findTopmostFocusTrap`, `focusAfterRecoveryNoticeRemoval`
- **Used By:** `MobileDrawer.tsx`, `CommandPalette.tsx`, `SearchModal.tsx`, `ConfirmDialog.tsx`, `AddProjectModal.tsx`, `TaskDetailPanel.tsx`, `TaskJar.tsx`, `FocusMode.tsx`, `DailyPlanningModal.tsx`, `DailyReviewModal.tsx`, and plugin permission dialogs.
- **Notes:** Each active trap marks its exact container with `data-focus-trap-active="true"`; recovery notices and keyboard handling use the same topmost resolver rather than guessing from an outer `role="dialog"`. The hook gives containers without an existing `tabindex` a temporary `tabindex="-1"` fallback and removes it on cleanup. It queries tabbable elements (`a[href]`, enabled form controls/buttons, and explicit `tabindex` targets) while excluding `tabindex="-1"`, hidden, CSS-hidden, and inert controls. Tab on the last element wraps to the first; Shift+Tab on the first wraps to the last. When no enabled child remains, both keys are prevented and focus stays on the exact topmost trap fallback. Cleanup restores the original target only while it remains connected, rendered, enabled, and non-inert; otherwise shared scoped/global repair prevents focus from falling to `body`.

---

## useNudges.ts

- **Path:** `src/ui/hooks/useNudges.ts`
- **Purpose:** Evaluates contextual nudge rules periodically from existing task state. No API calls — purely derived from in-memory data. Respects per-type enable/disable settings. Session-scoped dismissed set prevents re-showing dismissed nudges.
- **Key Exports:** `useNudges`
- **Params:**
  - `options: UseNudgesOptions` -- `{ tasks: Task[], settings: GeneralSettings, intervalMs?: number }`
- **Return Value:** `{ activeNudges: Nudge[], dismiss: (id: string) => void }`
- **Key Dependencies:** `core/nudges.ts` (evaluateNudges), `format-date.ts` (toDateKey), `SettingsContext` (GeneralSettings)
- **Used By:** `App.tsx`
- **Notes:** Nudge types: `overdue_alert`, `deadline_approaching`, `stale_tasks`, `empty_today`, `overloaded_day`. Each type maps to a corresponding `nudge_*` setting key for per-type toggling. Initial evaluation is deferred to idle time (or a short timeout fallback) to avoid competing with first paint; periodic interval evaluation remains unchanged.

---

## useCalendarNavigation.ts

- **Path:** `src/ui/views/calendar/useCalendarNavigation.ts`
- **Purpose:** Calendar navigation state and actions. Manages the selected date, view mode (day/week/month), navigation (next/prev/today), and period label formatting. Respects the user's configured week start day.
- **Key Exports:** `useCalendarNavigation`, `CalendarMode` (type), `getWeekStart` (utility), `getWeekDays` (utility)
- **Params:** (options object, all optional)
  - `initialMode?: CalendarMode` -- initial calendar mode (default: `"week"`)
  - `onModeChange?: (mode: CalendarMode) => void` -- callback when mode changes
- **Return Value:**
  - `selectedDate: Date` -- the currently selected/focused date
  - `mode: CalendarMode` -- current mode (`"day"` | `"week"` | `"month"`)
  - `setMode: (mode: CalendarMode) => void` -- change mode (also calls `onModeChange`)
  - `goNext: () => void` -- advance by one day/week/month depending on mode
  - `goPrev: () => void` -- go back by one day/week/month depending on mode
  - `goToday: () => void` -- set selected date to today
  - `setDate: (d: Date) => void` -- set selected date to a specific date
  - `isCurrentPeriod: boolean` -- true if the current period contains today
  - `periodLabel: string` -- formatted label for the current period (e.g., "Monday, Feb 21, 2026", "Feb 16–22, 2026", "February 2026")
  - `weekStartDay: number` -- 0 for Sunday, 1 for Monday, 6 for Saturday
- **Key Dependencies:** `useGeneralSettings` (for `week_start` setting)
- **Used By:** `CalendarView.tsx`
- **Exported Utilities:**
  - `getWeekStart(date: Date, weekStartDay: number): Date` -- returns the start of the week containing `date`, respecting the given week start day
  - `getWeekDays(date: Date, weekStartDay: number): Date[]` -- returns all 7 days of the week containing `date`
- **Notes:** The `week_start` setting supports `"sunday"`, `"monday"`, and `"saturday"` values, which are converted to numeric offsets (0, 1, 6). `isCurrentPeriod` checks whether today falls within the currently displayed day/week/month. `periodLabel` formats differently for each mode: full date for day, date range for week (handling cross-month and cross-year ranges), and month+year for month. Month navigation clamps to the last valid day in the target month when moving from a longer month. Calendar Day/Week completion is handled as a single-flight awaited mutation: native named sibling controls are disabled and `aria-busy` while pending, applied-persistence-pending is applied, and rejection keeps a focused local Retry.

## 9+ remediation notes

- `useFocusTrap` is now part of the required modal pattern for dialogs that overlay the app, including Daily Planning and Daily Review. New modals should pair it with `role="dialog"`, `aria-modal="true"`, a visible label, Escape handling owned by the topmost scope, and focus restoration. Those root-body portals sit above the Sidebar and below nested `z-50` modals; pending saves retain the dialog/error and block backdrop, route/history, Escape, and `beforeunload` dismissal until a focused Retry can recover.
