# Frontend Context Providers Reference

> Overview of the app's context providers and how they relate to each other. The exact number of context files may evolve; this doc focuses on the stable provider responsibilities and dependencies.

---

## Provider Nesting Order

The providers are nested in `App.tsx` in this order (outermost first):

```
RecoveryNoticeProvider
  ApplicationLifecycleProvider
    UpdaterProvider
      SettingsProvider
        TaskProvider
          PluginProvider
            UndoProvider
              AppStateProvider
                <AppContent />
```

`RecoveryNoticeProvider` owns one DOM host for actionable recovery notices and queued toasts. It moves that same host into the topmost exact container marked `data-focus-trap-active="true"` by `useFocusTrap` (including Settings, Focus Mode, nested ConfirmDialog, and plugin dialogs) so every Retry/Dismiss/Undo/Redo action is inside the active tab loop, then moves it back under `body` when no trap is active. It does not infer ownership from an outer `aria-modal` wrapper. Moving one host preserves live announcements, stable identity, and action state. Recovery actions stay mounted, disabled, and `aria-busy` while their retry is unresolved, so focused controls do not disappear during the pending interval. Shared post-removal focus repair runs only after success/dismissal and keeps a valid destination in the current topmost trap; if no enabled child remains, the trap's stable programmatic fallback receives focus. Without a trap it preserves an action-selected destination, restores a connected origin, or focuses the global app landmark rather than `body`/inert content.

`ApplicationLifecycleProvider` uses the renderer-shell native bridge installed by the dynamically loaded main application entry. Packaged server credentials and readiness are established earlier by `main.tsx`, before this provider or any application/service graph is imported, so sidecar startup failure cannot expose a partial app. The internal direct-service lifecycle remains available to focused harnesses but is not selected by an active packaged or browser transport. The provider exposes `flush`, `quit`, and `restart`, and renders a `role="alert"` through the recovery host when preparation or persistence fails. Every native/persistence notice receives a monotonically increasing renderer generation. An internal direct-adapter settings/comment mutation that committed in memory but failed its sql.js flush supplies a **Retry save** action; the action captures that exact generated failure and retries the service's retained durability state, not the storage mutation. Its resolve/reject may clear or update only the same generation, so a newer overlapping failure remains visible and independently retryable. Unscoped automatic `junban:lifecycle-recovered` acknowledgements are ignored while exact retries are active and otherwise acknowledge only the currently captured retryable generation. Focus transfer and post-removal repair likewise verify the exact logical notice generation; a focused transfer intent is carried through uncommitted intermediate generations when A, B, and C replace one another in a single React batch, so the final notice receives focus and an older settlement cannot move it away. If focused rendered A is synchronously replaced by logical B and B recovers before React commits it, cleanup detects focus in the rendered notice being removed, clears B's stale transfer intent, and repairs focus to the active modal scope or app fallback rather than `body`. Other lifecycle alerts remain dismissible. The provider does not dispose on React unmount, so Strict Mode's development remount cannot tear down the application runtime.

`UpdaterProvider` owns the Tauri check/install/restart operation and serialized operation lock for the app lifetime. `AboutTab` only renders this state. Tab changes, Settings close, and About unmount therefore cannot lose installation progress or `installed-awaiting-restart`; after installation applies, only restart can be retried and the installer cannot run again.

`AIProvider` and `VoiceProvider` are now feature-scoped instead of app-global. They mount only around AI/voice entry points like `AIChat`, `AITab`, and `VoiceTab`, which keeps those chunks off the default startup path while preserving the same feature APIs.

This nesting order still matters because inner providers can depend on outer ones (for example, feature-scoped AI still depends on `TaskProvider`, and `AppStateProvider` aggregates read-only state from the global providers above it).

`AppContent` also owns two cross-surface coordinators. Selected-task admission asks `useRouting`'s complete blocker set before every replacement, so list/global keyboard actions, reminders, search/context actions, and `junban:open-task-detail` cannot bypass a pending Task Details draft. Bulk complete/delete/move/tag attempts are retained by `useBulkActions` above the transient bar: its synchronous pending ref blocks route/history and task selection, its rendered state owns unload protection, and its exact retry remains available after a bar remount. A failure keeps selection; a durable or committed-persistence-pending result applies and clears once.

---

## TaskContext.tsx

- **Path:** `src/ui/context/TaskContext.tsx`
- **Purpose:** Central task snapshot and mutation contract. It keeps read lifecycle state separate from mutation outcomes.
- **Key Exports:**
  - `TaskProvider` and `useTaskContext()`
  - `TaskState`, `TaskRefreshOutcome`, and the re-exported typed mutation outcome/helpers from `src/ui/task-mutations.ts`
- **Context Value:**
  - `state.tasks: Task[]` -- the last complete task snapshot plus exact acknowledged mutation values applied since that read
  - `state.hasLoaded` -- whether any complete snapshot has loaded
  - `state.loading` -- whether a task read is active
  - `state.loadError` -- blocking initial-read error only
  - `state.refreshError` -- non-destructive later refresh/reconciliation error
  - Task create/update/complete/delete/restore and bulk methods return `Promise<TaskMutationOutcome<T>>`, where `T` is the exact API receipt (`Task`, single-operation transaction receipt, or compact bulk `{ results, *Delta }` envelope); `createTask` also accepts the task API's optional retained `{ idempotencyKey }` mutation option
  - `refreshTasks(): Promise<TaskRefreshOutcome>` -- records the correct initial/later read state and retains existing tasks on failure
- **Mutation outcome states:**
  - `durably-acknowledged` -- committed and durably acknowledged, with the actual returned value
  - `committed-persistence-pending` -- the domain change is known applied but durability recovery remains pending; callers must not repeat the domain mutation
  - `failed` -- pre-commit or commit-unknown failure with operation, optional canonical code/commit knowledge, message, and retryability metadata
- **Command helpers:** `isTaskMutationApplied`, `isTaskMutationDurablyAcknowledged`, and `requireTaskMutationApplied`. The last helper resolves both applied states but throws `TaskMutationCommandError` for `failed`, giving action/command bridges rejection semantics without inventing task values.
- **Key Dependencies:** Typed task API functions and the saved diagnostics log.
- **Used By:** Task views/handlers, bulk actions, feature-scoped AI refresh, plugins, and app state.
- **Notes:** Mutation failures never enter initial-load state. A pending-persistence outcome performs only a read reconciliation; it never reissues the mutation, and the direct runtime keeps its lifecycle **Retry save** recovery visible. Quick Capture forwards its stable request identity through `createTask`, allowing an explicit same-payload **Check save** to join/replay persistence without a second domain create. Replayed task values upsert by task ID in the reducer rather than duplicating the local snapshot. Recurring completions apply the exact completed value first, so a failed follow-up recurrence read remains a committed action and is reported through `refreshError`. `Map`/`Set` are used for efficient bulk reducer updates.
- **Leaf contract:** `App`, `AppLayout`, `ViewRenderer`, task-list/detail views, metadata controls, menus, bulk hooks, and workflow controllers preserve `Promise<TaskMutationOutcome<…>>`; they must not coerce it to `void`. The action-owning leaf uses `isTaskMutationApplied` to decide whether to clear, close, navigate, advance, or celebrate. A failed outcome retains local context and announces its message; committed-persistence-pending transitions once while lifecycle recovery stays globally visible.

---

## AIContext.tsx

- **Path:** `src/ui/context/AIContext.tsx` (482 lines)
- **Purpose:** AI chat state and operations. Manages chat messages, SSE streaming, tool call handling, configuration, voice call mode, message editing/regeneration, and multi-session management.
- **Key Exports:**
  - `AIProvider` -- context provider component
  - `useAIContext()` -- hook to consume the context
- **Context Value:**
  - `config: AIConfigInfo | null` -- current AI provider config
  - `isConfigured: boolean` -- whether a provider is set up (checks `hasApiKey` or local providers like ollama/lmstudio, or plugin providers via `:` in name)
  - `messages: AIChatMessage[]` -- chat history (tool messages are filtered out)
  - `isStreaming: boolean` -- whether a response is currently streaming
  - `sendMessage: (text: string) => Promise<void>` -- send a chat message and process the SSE stream
  - `clearChat: () => Promise<void>` -- clear chat history and reset active session
  - `restoreMessages: () => Promise<void>` -- restore chat history from the API (called on mount)
  - `updateConfig: (config) => Promise<void>` -- update AI provider settings (clears messages)
  - `refreshConfig: () => Promise<void>` -- re-fetch config from the API
  - `retryLastMessage: () => void` -- retry the last failed message (removes error + user message, re-sends)
  - `voiceCallActive: boolean` -- whether voice call mode is active
  - `setVoiceCallMode: (active: boolean) => void` -- toggle voice call mode (also updates a ref for use inside streaming)
  - `dataMutationCount: number` -- increments when AI tools mutate projects/tags (watch this to refresh data)
  - `editAndResend: (messageIndex: number, newText: string) => void` -- truncate history at index and re-send with new text
  - `regenerateLastResponse: () => void` -- remove the last assistant response and re-send the last user message
  - `sessions: ChatSessionInfo[]` -- list of all chat sessions
  - `activeSessionId: string | null` -- currently active session ID
  - `createNewSession: () => Promise<void>` -- start a new chat session (clears current messages)
  - `switchSession: (sessionId: string) => Promise<void>` -- switch to a different session (loads its messages)
  - `deleteSession: (sessionId: string) => Promise<void>` -- delete a session (clears messages if it was active)
  - `renameSession: (sessionId: string, title: string) => Promise<void>` -- rename a session
  - `refreshSessions: () => Promise<void>` -- re-fetch the sessions list
- **SSE Stream Parsing:** Parses server-sent events from `sendChatMessage` API:
  - `token` -- appends text to the current assistant message
  - `tool_call` -- records tool invocations (parsed as array of `{ id, name, arguments }`)
  - `tool_result` -- records tool output; tracks task-mutating tools (`create_task`, `complete_task`, `update_task`, `delete_task`) and data-mutating tools (`create_project`, `update_project`, `delete_project`, `add_tags_to_task`, `remove_tags_from_task`) for targeted refresh
  - `done` -- marks a tool round complete; triggers `refreshTasks` if task mutations occurred, increments `dataMutationCount` if data mutations occurred, then resets accumulators for the next round
  - `error` -- sets error state on the message with parsed `errorCategory` and `retryable` flags (structured JSON or legacy string format)
- **Safety Timeout:** A 90-second safety timeout (`SAFETY_TIMEOUT_MS`) cancels the stream reader if no `done` event is received, preventing a stuck spinner.
- **Key Dependencies:** `api` (getAIConfig, updateAIConfig, sendChatMessage, getChatMessages, clearChat, listChatSessions, createNewChatSession, switchChatSession, deleteChatSession, renameChatSession), `useTaskContext` (refreshTasks)
- **Used By:** `AIChatPanel.tsx`, `AITab.tsx` (settings), `SessionHistory.tsx`, any component tracking `dataMutationCount`
- **Notes:** Messages are loaded via `restoreMessages` to restore chat history across page refreshes (tool messages are filtered out). The `sendMessage` function handles the full SSE lifecycle and refreshes sessions after completion. Session create/switch/rename/delete and memory mutations have transport parity because each API adapter delegates to the same bootstrapped `ChatSessionService`/`AiMemoryService`; contexts update React state from canonical API outcomes rather than performing storage saves or emitting events. The `isConfigured` check also handles plugin providers (names containing `:`). Initial config hydration is deferred with a shared idle-or-timeout startup scheduler to avoid the earliest startup window.
- **Mounting:** This provider is no longer mounted at the app root. It is wrapped around AI surfaces on demand via `src/ui/context/AIFeatureProvider.tsx` and `src/ui/context/AIVoiceFeatureProviders.tsx`.

---

## PluginContext.tsx

- **Path:** `src/ui/context/PluginContext.tsx` (139 lines)
- **Purpose:** Plugin system state. Manages installed plugins, registered commands, status bar items, panels, and views with individual refresh functions.
- **Key Exports:**
  - `PluginProvider` -- context provider component
  - `usePluginContext()` -- hook to consume the context
- **Context Value:**
  - `plugins: PluginInfo[]` -- installed plugins with status
  - `commands: PluginCommandInfo[]` -- registered plugin commands
  - `statusBarItems: StatusBarItemInfo[]` -- status bar items
  - `panels: PanelInfo[]` -- sidebar panels
  - `views: ViewInfo[]` -- custom views
  - `resourceStates` -- explicit loading/ready/error plus `hasData` for plugins, commands, status bar, panels, and views
  - `refreshPlugins: () => Promise<void>` -- re-fetch plugin list
  - `refreshCommands: () => Promise<void>` -- re-fetch commands
  - `refreshStatusBar: () => Promise<void>` -- re-fetch status bar items
  - `refreshPanels: () => Promise<void>` -- re-fetch panels
  - `refreshViews: () => Promise<void>` -- re-fetch views
  - `reconciliationState` -- app-lifetime applied-mutation/read-refresh state
  - `reconcileAppliedMutation(message)` / `retryPluginReconciliation()` -- refresh all plugin resources without repeating an already-applied mutation
  - `executeCommand: (id: string) => Promise<void>` -- execute a command by ID (also refreshes status bar and panels)
- **Polling:** Status bar items and panels are polled every 30 seconds via `setInterval` to pick up dynamic updates from running plugins.
- **Key Dependencies:** `api` (listPlugins, listPluginCommands, getStatusBarItems, getPluginPanels, getPluginViews, executePluginCommand)
- **Used By:** `Sidebar.tsx` (panels, views), `App.tsx` (commands, status bar), `PluginsTab.tsx`, `PluginStoreView.tsx`
- **Notes:** Plugin and plugin-view hydration still run eagerly on mount so plugin-provided start views and sidebar entries are available immediately. Plugin commands, status bar items, and panels are deferred through a shared idle-or-timeout startup scheduler to reduce startup contention while preserving the same eventual data flow. Every resource keeps last-known data on refresh failure and records a privacy-safe diagnostic; initial failure remains distinguishable from a successful empty response. Refresh promises reject so command/mutation callers can surface post-mutation refresh failure. Approve/revoke/install/uninstall and enable-state callers report mutation success separately, then enter app-lifetime reconciliation. Reconciliations are serialized through all resource settlements and carry a latest-request epoch: an older success or rejection cannot clear or replace a newer reconciliation, and stale mutation controls stay disabled until the newest refresh succeeds. A current failed reconciliation retains every last-known list and exposes read-only **Retry refresh**; it never repeats or reverses the mutation. Per-resource request sequences and the mounted guard fence stale StrictMode responses. The `executeCommand` function automatically refreshes status bar and panels after execution completes.

---

## VoiceContext.tsx

- **Path:** `src/ui/context/VoiceContext.tsx` (292 lines)
- **Purpose:** Voice system state and operations. Manages STT/TTS providers, voice settings, listening state, transcription, and TTS playback.
- **Key Exports:**
  - `VoiceProvider` -- context provider component
  - `useVoiceContext()` -- hook to consume the context
- **Context Value:**
  - `settings: VoiceSettings` -- all voice settings (providers, mode, mic, API keys, etc.)
  - `updateSettings: (patch: Partial<VoiceSettings>) => void` -- update settings (persisted to localStorage)
  - `registry: VoiceProviderRegistry` -- STT/TTS provider registry (rebuilt when API keys change)
  - `sttProvider: STTProviderPlugin | undefined` -- currently selected STT provider instance
  - `ttsProvider: TTSProviderPlugin | undefined` -- currently selected TTS provider instance
  - `ttsVoices: Voice[]` -- available TTS voices for current provider
  - `ttsModels: TTSModel[]` -- available TTS models for current provider
  - `isListening: boolean` -- STT listening active (set by consumers; context just tracks the flag)
  - `isTranscribing: boolean` -- STT transcription in progress
  - `isSpeaking: boolean` -- TTS playback active
  - `ensureRegistryLoaded: () => Promise<void>` -- lazily initialize the provider registry when voice features are entered/used
  - `localProvidersLoaded: boolean` -- whether local voice providers have been registered
  - `ensureLocalProvidersLoaded: () => Promise<void>` -- lazily register local STT/TTS providers when needed
  - `startListening: () => void` -- set listening state to true
  - `stopListening: () => void` -- set listening state to false
  - `speak: (text: string) => Promise<void>` -- TTS playback (strips markdown, truncates, supports browser and API-based TTS)
  - `cancelSpeech: () => void` -- cancel TTS playback (handles both browser speechSynthesis and audio buffer playback)
  - `transcribeAudio: (audio: Blob) => Promise<string>` -- transcribe an audio blob via STT provider
- **VoiceSettings Interface:**
  - `sttProviderId, ttsProviderId` -- selected provider IDs
  - `voiceMode: "off" | "push-to-talk" | "vad"` -- input mode
  - `ttsEnabled, ttsVoice, ttsModel` -- TTS settings
  - `autoSend: boolean` -- auto-send transcript to AI
  - `microphoneId: string` -- selected microphone device
  - `smartEndpoint: boolean` -- VAD smart endpoint detection
  - `gracePeriodMs: number` -- VAD grace period (default 1500ms)
  - `groqApiKey, inworldApiKey` -- provider API keys
- **Key Dependencies:** `VoiceProviderRegistry` from `ai/voice/registry.js`, `createDefaultVoiceRegistry` from `ai/voice/provider.js`, `BrowserTTSProvider` from `ai/voice/adapters/browser-tts.js`, `playAudioBuffer` from `ai/voice/audio-utils.js`, `localStorage` for persistence
- **Used By:** `AIChatPanel.tsx`, `VoiceTab.tsx`, `useVoiceCall.ts`, `useVAD.ts`
- **Notes:** Settings are persisted to `localStorage` under `junban-voice-settings`. The provider registry and local-provider registration are lazy/on-demand (via `ensureRegistryLoaded` and `ensureLocalProvidersLoaded`) instead of auto-warming on provider mount. Voice list and model list refresh when the TTS provider changes. The `speak` function strips markdown formatting (code blocks, inline code, markdown punctuation), truncates to 5000 chars for browser TTS or 2000 chars for API TTS, and supports both `BrowserTTSProvider.speakDirect()` and API-based `synthesize()` + `playAudioBuffer()`. Cancellation handles both `window.speechSynthesis.cancel()` and audio buffer cancellation via a ref.
- **Mounting:** This provider is feature-scoped. `src/ui/context/VoiceFeatureProvider.tsx` mounts it for the Voice settings tab, and `src/ui/context/AIVoiceFeatureProviders.tsx` mounts it for AI chat.

---

## UndoContext.tsx

- **Path:** `src/ui/context/UndoContext.tsx` (94 lines)
- **Purpose:** Undo/redo system backed by an `UndoManager` class, with toast notifications for undo/redo feedback.
- **Key Exports:**
  - `UndoProvider` -- context provider component
  - `useUndoContext()` -- hook to consume the context
- **Context Value:**
  - `undoManager: UndoManager` -- the underlying undo manager instance (from `core/undo.js`)
  - `undo: () => Promise<void>` -- undo the last action (shows toast with redo option)
  - `redo: () => Promise<void>` -- redo the last undone action (shows toast with description)
  - `canUndo: boolean`
  - `canRedo: boolean`
  - `toast: ToastInfo | null` -- head of the FIFO toast queue
  - `dismissToast: (id: string) => void` -- remove only that stable toast identity when its action is not pending
  - `setToastActionPending: (id: string, pending: boolean) => void` -- lock/unlock every queue removal path for one action identity
  - `showToast: (message: string, action?: { label: string; onClick: () => void | Promise<void> }) => string` -- synchronously submit a custom toast queue update and return its stable ID
- **ToastInfo Interface:**
  - `id: string` -- stable queue/render identity
  - `message: string` -- text displayed in the toast
  - `actionLabel?: string` -- optional action button label (e.g., "Redo")
  - `onAction?: () => void | Promise<void>` -- callback for the action button
  - `returnFocusTarget?: HTMLElement | null` -- connected element focused when the toast was queued
  - `undoToken?: number` -- exact redo-stack entry identity for an undo action toast
- **Key Dependencies:** `UndoManager` from `core/undo.js`
- **Used By:** `App.tsx` (renders Toast from undo context), `useTaskHandlers.ts` (pushes undo entries for task completion/deletion)
- **Notes:** The `UndoManager` is created once via `useState` initializer. Undo and redo peek and await their operation before moving the exact tokenized stack entry; rejection leaves source state unchanged. Queue subscriptions and newer undo actions may invalidate stale actions only when that toast is not pending. A pending identity survives direct dismiss, stack notification, and replacement until its exact action settles. Redo fulfillment removes that identity; stale-token, execution, or ambiguous rejection propagates to `Toast`, which keeps and re-enables the same action with bounded visible feedback. `showToast` acknowledges queue submission only; reminder delivery never waits for **View**.

---

## SettingsContext.tsx

- **Path:** `src/ui/context/SettingsContext.tsx`
- **Purpose:** General application settings management. Loads and validates client-visible settings, serializes allowlisted writes through the transport-neutral `AppSettingsService` contract, and applies visual effects (accent color, density, font size, animations) immediately.
- **Key Exports:**
  - `SettingsProvider` -- context provider component
  - `useGeneralSettings()` -- hook to consume the context
- **Context Value:**
  - `settings: GeneralSettings` -- renderable UI settings (safe defaults on hydration failure)
  - `authoritativeSettings: GeneralSettings | null` -- last complete persisted hydration; `null` gates reminder delivery
  - `loaded: boolean` -- whether the UI may render settings/defaults
  - `hydrationStatus: "loading" | "ready" | "error"` and `hydrationError` -- persisted-authority state, distinct from UI readiness
  - `settingWriteStates` -- per-key pending/error state for optimistic writes
  - `updateSetting: <K>(key, value) => Promise<SettingWriteOutcome<K>>` -- awaitable acknowledged/failed result; serialized authoritative state changes only after persistence acknowledges them
  - `retrySetting(key)` -- retries the exact value retained by the latest failed write for that key
  - `refreshSettings(): Promise<GeneralSettings>` -- fetches, validates, applies, and returns one exact persisted snapshot; rejection pauses reminder work
- **GeneralSettings Interface:**
  - `accent_color: string` -- hex color for accent
  - `density: "compact" | "default" | "comfortable"`
  - `font_size: "small" | "default" | "large"`
  - `reduce_animations: "true" | "false"`
  - `week_start: "sunday" | "monday" | "saturday"`
  - `date_format: "relative" | "short" | "long" | "iso"`
  - `time_format: "12h" | "24h"`
  - `default_priority: "none" | "p1" | "p2" | "p3" | "p4"`
  - `confirm_delete: "true" | "false"`
  - `start_view: "inbox" | "today" | "upcoming" | "ai-chat"`
  - `sound_enabled, sound_volume, sound_complete, sound_create, sound_delete, sound_reminder` -- sound settings
  - `notif_browser, notif_toast: "true" | "false"` -- system-channel and accessible in-app reminder controls
  - `notif_default_offset: "0" | "5" | "15" | "30" | "60"` -- validated reminder offset
  - `calendar_default_mode: "day" | "week" | "month"` -- default calendar view mode
  - `daily_capacity_minutes: string` -- daily work capacity in minutes (default "480" = 8h), shown in Today view capacity bar
- **Visual Side Effects:** On setting change, immediately applies:
  - `accent_color` -> clears the former inline hover derivative and sets only the decorative `--color-accent`; semantic hover/action/foreground/focus properties remain stylesheet-owned so an arbitrary persisted color cannot override their static compatibility fallbacks
  - `density` -> adds/removes `density-compact` / `density-comfortable` class on `<html>`
  - `font_size` -> adds/removes `font-small` / `font-large` class on `<html>`
  - `reduce_animations` -> toggles `reduce-motion` class on `<html>`
- **Key Dependencies:** `api` (getAppSetting, setAppSetting)
- **Used By:** `GeneralTab.tsx`, `AppearanceTab.tsx`, `DatePicker.tsx`, `useSoundEffect.ts`, `Today.tsx`, `Project.tsx`, and any component that reads user preferences
- **Notes:** The provider loads settings via one batch fetch on mount, but no longer hides the whole app while waiting. Visual defaults come from `DEFAULT_SETTINGS` plus early theme/bootstrap work in `main.tsx`, then persisted settings replace them as soon as the fetch resolves. UI readiness and persisted authority are deliberately separate: a failed load renders defaults, records a diagnostic, exposes an accessible **Retry settings** alert, and leaves `authoritativeSettings` null so reminder claims remain paused. A successful refresh supplies authority and activates the worker. Every refresh waits for already-requested local writes; if another write starts during the read, that response is discarded and fetched again. Hydration sequences are fenced so an older response cannot overwrite or authorize work behind a newer refresh. Local writes are serialized in invocation order and return discriminated outcomes. Optimistic values receive visible per-key saving/failure state and exact-value retry; a rejected value never enters `authoritativeSettings`, so reminder delivery cannot use it. Hydration and write notices render through the shared recovery host, so their actions remain inside the topmost modal focus scope. A delayed older response also cannot clear the pending/error state for a newer same-key value. Packaged direct persistence still rejects a post-commit flush failure and `ApplicationLifecycleProvider` shows the retained safe retry action. All setting values are stored as strings in the backend. Typed enums, booleans, notification offsets, accent color, and sound volume are validated while loading; malformed persisted values retain defaults instead of silently enabling a channel or exposing an invalid option. The `darkenColor` helper converts hex to HSL, reduces lightness, and converts back. The context default is render-safe but non-authoritative.

---

## AppStateContext.tsx

- **Path:** `src/ui/context/AppStateContext.tsx` (42 lines)
- **Purpose:** Read-only aggregated app state to reduce prop drilling. Provides a single context with the most commonly needed state values from across the app.
- **Key Exports:**
  - `AppStateProvider` -- context provider component
  - `useAppState()` -- hook to consume the context
- **Context Value (`AppState` interface):**
  - `currentView: View` -- active view/route
  - `projects: ProjectType[]` plus `projectLoadState` / `retryProjects` -- last-known projects and explicit recovery state
  - `selectedProjectId: string | null` -- currently selected project
  - `selectedRouteTaskId: string | null` -- task ID from route params
  - `selectedPluginViewId: string | null` -- active plugin view ID
  - `selectedFilterId: string | null` -- active filter ID
  - `selectedTaskId: string | null` -- currently selected task in list
  - `multiSelectedIds: Set<string>` -- bulk-selected task IDs
  - `featureSettings: GeneralSettings` -- current feature flag values
  - `pluginViews: ViewInfo[]` -- registered plugin views
  - `sections: Section[]` plus scoped `sectionLoadState` / `retrySections` -- project sections without cross-project stale display
  - `availableTags: string[]` plus `tagLoadState` / `retryTags` -- last-known tag names and recovery state
  - `tasks: Task[]` -- all tasks
- **Key Dependencies:** Types from `core/types.js`, `hooks/useRouting.js`, `api/index.js`, `SettingsContext.js`
- **Used By:** Any deeply nested component that needs read-only access to app state without prop drilling
- **Notes:** This is a pure pass-through context -- it does not manage any state itself. The `AppStateProvider` receives its `value` prop from `App.tsx`, which computes it from the various other contexts and local state. `useAppState` also keeps onboarding-marker and saved-filter reads explicit: setup remains undecided on marker failure, every acknowledged read decides both open and closed, and only the persisted string `true` closes first-run setup. A failed saved-filter read does not authorize a genuine empty sidebar. App-level recovery notices expose read-only retry and retain last-known filters. Saved-filter hydration adopts snapshots through the app-lifetime coordinator, and Sidebar **My Views** consumes that coordinator's authoritative snapshot. The coordinator fences reads when a semantic add/update/delete is queued, serializes persistence attempts across mounts and transports, and tracks requested separately from applied generations. Every applied result broadcasts before the next attempt begins, including committed-persistence-pending, so a later pre-commit failure leaves that applied snapshot visible. A definite pre-commit failure also broadcasts without changing the acknowledged AppState/Sidebar snapshot; its cloned mutation, exact intended field patch, compare-and-set base, editable draft, and bounded sanitized error remain in the app-lifetime coordinator until a safe retry/edit reconciliation or explicit discard. Retry re-evaluates at the queue head, preserves disjoint newer fields, and exposes overlapping authority as a conflict rather than overwriting it. Active retry generations are app-wide so remounted recovery controls stay busy and discard is refused atomically until settlement. Pending durability records retain each exact serialized generation; direct lifecycle recovery broadcasts durable state, while fetch-mode pending state cannot be cleared by an unverifying read. Listeners are removed on cleanup. Advanced views like calendar, stats, and matrix now enter through `plugin-view` routing plus `pluginViews`, rather than dedicated core route state. Throws if used outside the provider.

---

## BlockedTaskIdsContext.tsx

- **Path:** `src/ui/context/BlockedTaskIdsContext.tsx`
- **Purpose:** Provides the set of task IDs that are currently blocked (e.g., by dependencies or other constraints) to avoid prop drilling.
- **Key Exports:**
  - `BlockedTaskIdsProvider` -- context provider component
  - `useBlockedTaskIds()` -- hook to consume the context
- **Context Value:** `Set<string>` -- IDs of blocked tasks
- **Used By:** `TaskItem.tsx`, `TaskList.tsx`

---

## AIContext — 3-Context Split

The `AIContext.tsx` facade composes three granular contexts from `src/ui/context/ai/`:

| File                   | Context            | Purpose                                                                                                                                                                                    |
| ---------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AIConfigContext.tsx`  | `AIConfigContext`  | AI provider configuration state (`config`, `isConfigured`, `updateConfig`, `refreshConfig`)                                                                                                |
| `AIChatContext.tsx`    | `AIChatContext`    | Chat messages and streaming (`messages`, `isStreaming`, `sendMessage`, `clearChat`, `retryLastMessage`, `editAndResend`, `regenerateLastResponse`, `voiceCallActive`, `dataMutationCount`) |
| `AISessionContext.tsx` | `AISessionContext` | Multi-session management (`sessions`, `activeSessionId`, `createNewSession`, `switchSession`, `deleteSession`, `renameSession`)                                                            |

Supporting hooks in `src/ui/context/ai/`:

- `useAISendMessage.ts` -- SSE stream processing, tool call handling, mutation tracking
- `useAIMessageActions.ts` -- edit/resend, regenerate, retry logic
- `useAISessionManagement.ts` -- session CRUD and switching

The `useAIContext()` hook from `AIContext.tsx` merges all three contexts into a single flat object for backward compatibility.

## 9+ remediation notes

- `PluginProvider` pauses live status/panel polling while `document.hidden` is true and refreshes once when the document becomes visible again. This preserves live plugin UI updates without wasting background work.

## Cross-cutting remediation contracts

`SettingsContext` and onboarding state distinguish failed authenticated hydration from a legitimate empty profile. After token rotation, Welcome offers actionable Server Connection recovery without persisting onboarding completion; the App performs the non-inert focus handoff in order and restores the unfinished flow if Settings closes. Complete-backup operations are owned outside a Settings tab so pending, unknown, committed, and exact same-identity retry outcomes survive unmounts.

Voice feature state treats browser recognition sessions as generation-owned resources. Authoritative stop, unmount, provider/mode replacement, and teardown abort recognition before idle; stale results cannot reach transcript or auto-send, and permission denial is exposed as a retryable accessible alert.

Calendar consumers use the shared calendar-day contract: floating `YYYY-MM-DD` values remain date-only, while timestamp instants are classified in the browser-local calendar (CLI/local services use process-local time and MCP explicitly uses UTC).
