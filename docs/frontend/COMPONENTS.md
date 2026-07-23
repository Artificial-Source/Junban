# Frontend Components Reference

> Overview of the key components in `src/ui/components/`, grouped by category. Treat exact file sizes as incidental; use the code as the source of truth when a component is actively changing.

---

## Task Components

### TaskInput.tsx and TaskInputCore.tsx

- **Paths:** `src/ui/components/TaskInput.tsx`, `src/ui/components/TaskInputCore.tsx`
- **Purpose:** `TaskInputCore` owns the reusable natural-language field, lazy parser, preview, retained mutation identity, and accessible retry behavior. `TaskInput` is the application wrapper that injects the persisted `default_priority` from `SettingsContext`.
- **Key Exports:** `TaskInput`, `TaskInputCore`, `TaskInputCoreProps`
- **Core props:**
  - `onSubmit: (input: ParsedTask, submittedValue: string, mutation?: { idempotencyKey }) => Promise<TaskMutationOutcome<Task>>` -- callback receives the exact raw draft and a retained create identity
  - `defaultDueDate?: Date`, `defaultPriority?: string` -- supply defaults only when parsing found none
  - `value?`, `onValueChange?` -- optional controlled-input pair for owners that must retain a draft until an external acknowledgement
  - `disabled?`, `inputAriaDescribedBy?` -- unresolved-state and feedback association controls
- **Key Dependencies:** lazy `parseTask` from `../../parser/task-parser.js`; the wrapper alone depends on `SettingsContext`
- **Used By:** ordinary application views use `TaskInput`; the context-free packaged Quick Capture graph uses `TaskInputCore` so importing it cannot pull the main settings/API graph across the native startup gate.
- **Notes:** Shows a live preview line below the input displaying every parsed state. Create activation is awaited and duplicate submission is disabled. A failed or commit-unknown outcome retains the draft, focus, stable idempotency key, accessible error, and explicit safe retry; both durable and committed-persistence-pending outcomes clear the draft without repeating the create. Controlled owners still decide when clearing is safe; Quick Capture keeps its separate acknowledgement protocol. Preview labels and boundaries use contrast-safe semantic surface/accent tokens; priority, tag, date, project, recurrence, and duration colors remain only on `aria-hidden` decorative icons.

---

### TaskItem.tsx

- **Path:** `src/ui/components/TaskItem.tsx`
- **Purpose:** Renders one task row with completion, a dedicated task-title/open control, metadata, optional expansion, due-date/edit actions, and an optional sortable handle.
- **Key Exports:** `TaskItem` (wrapped in `React.memo`)
- **Props:**
  - `task: Task` -- the task data
  - `onToggle: (id: string) => Promise<TaskMutationOutcome<Task>>`
  - `onSelect: (id: string) => void`
  - `isSelected: boolean`, `isMultiSelected?: boolean`, `showCheckbox?: boolean`
  - `onMultiSelect?: (id, modifierState) => void`
  - `depth?: number`, `completedChildCount?: number`, `totalChildCount?: number`
  - `expanded?: boolean`, `onToggleExpand?: (id: string) => void`
  - `dragHandleProps?`, `dragHandleRef?` -- dedicated `@dnd-kit` activator attributes/ref
  - `onUpdateDueDate?`, `onContextMenu?`, `isBlocked?`
- **Key Dependencies:** `lucide-react` icons, `DatePicker.tsx`, `TaskItemContent.tsx`, `TaskItemActions.tsx`, `core/types.js`
- **Used By:** `TaskList.tsx` through the base and enhanced task-list implementations
- **Notes:** The row container is non-interactive. Its `Task: {title}` button is the only open-details target; it also exposes the stable task ID marker used by AppLayout's post-bulk focus owner. Completion, edit, due-date, expand, and drag controls are sibling buttons with task-specific accessible names. Compact task-row icon controls are 28 by 28 CSS pixels so transformed rendering remains safely above the 24px minimum; they stop Enter/Space propagation, expose focus-visible rings, and reveal hover actions with `group-focus-within`. Completion is awaited at the leaf, is disabled and `aria-busy` while unresolved, suppresses same-render repeat activation, and retains a focused local alert/retry after rejection. A committed-persistence-pending completion is already applied and is never domain-retried. The sortable path places pointer/keyboard listeners only on the named `Reorder task {title}` handle and supplies screen-reader keyboard instructions. Raw tag and priority colors appear only in `aria-hidden` decorative swatches; readable labels and completion boundaries use semantic foreground/action tokens that satisfy text and non-text contrast across Light, Dark, and Nord themes.

---

### TaskList.tsx

- **Path:** `src/ui/components/TaskList.tsx`
- **Purpose:** Startup-safe task list entry point that renders a lightweight base list immediately and lazily upgrades to the enhanced drag-and-drop/virtualized list when reordering is available.
- **Key Exports:** `TaskList`
- **Props:**
  - `tasks: Task[]`
  - `onToggle: (id: string) => Promise<TaskMutationOutcome<Task>>`
  - `onSelect: (id: string) => void`
  - `onReorder?: (orderedIds: string[]) => Promise<TaskMutationOutcome<void>>`
  - `selectedTaskId: string | null`
  - `selectedTaskIds?: Set<string>`
  - `onMultiSelect?: (id, event) => void`
  - `onAddSubtask?: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>`
  - `onUpdateDueDate?: (taskId: string, dueDate: string | null) => Promise<TaskMutationOutcome<Task>>`
  - `onContextMenu?: (taskId: string, position: { x: number; y: number }) => void` -- right-click context menu handler, passed through to TaskItem
- **Key Dependencies:** `task-list/TaskListBase.tsx`, `task-list/TaskListEnhanced.tsx`, `TaskItem.tsx`, `InlineAddSubtask.tsx`
- **Used By:** `Inbox.tsx`, `Today.tsx`, `Upcoming.tsx`, `Project.tsx`, `Completed.tsx`
- **Notes:** The base list handles tree flattening, expansion state, selection, inline subtask creation, due-date updates, and context menus without pulling drag/drop or virtualization code into the first render. Base, animated, and virtualized renderers all expose a native named `<ul>` whose direct rows are `<li>` elements. The enhanced list awaits reorder outcomes, disables duplicate drag completion, reports rejection locally, and keeps/restores the authoritative order rather than swallowing direct API failure.

---

### TaskDetailPanel.tsx

- **Path:** `src/ui/components/TaskDetailPanel.tsx`
- **Purpose:** Modal dialog showing full task details in a two-column layout: content area (title, description with Markdown preview, subtasks) on the left and metadata sidebar on the right.
- **Key Exports:** `TaskDetailPanel`
- **Props:**
  - `task: Task`
  - `tasks: Task[]` -- full task list for prev/next navigation
  - `projects: Project[]`
  - `onUpdate: (id, input) => void`
  - `onComplete: (id) => void`
  - `onDelete: (id) => void`
  - `onClose: () => void`
  - `onNavigateToTask: (id) => void`
  - `onAddSubtask?: (parentId, title) => void`
  - `onCompleteSubtask?: (id) => void`
  - `onDeleteSubtask?: (id) => void`
  - `onUpdateSubtask?: (id, input) => void`
  - `onReorderSubtasks?: (ids) => void`
  - `onAddComment?, onUpdateComment?, onDeleteComment?` -- awaited comment mutation callbacks
- **Key Dependencies:** `SubtaskSection.tsx`, `TaskMetadataSidebar.tsx`, `MarkdownMessage.tsx`, `TaskCommentsActivity.tsx`, `lucide-react`
- **Used By:** `App.tsx` (rendered as overlay when a task is selected)
- **Notes:** Title, description, subtask add/edit, hierarchy, reorder, metadata, relation, comment, and delete mutations are awaited within the modal. The panel resets workflow state only when `task.id` changes; same-task refreshes preserve dirty title/description/subtask/comment/relation drafts and local failures, while each clean idle committed field can synchronize independently. Relation reads are task-scoped loading/ready/error states: task changes immediately hide old-task data, same-task refresh failures retain last-known data, and Retry is local. Editors, order, confirmation context, and focus remain on rejected outcomes. All close/navigation paths are guarded while an owned mutation is unresolved, with accessible save-in-progress feedback, so a later failure cannot be unmounted. The modal registers the same `useRouting` blocker as the full Task Page; `App` also routes reminder actions, `junban:open-task-detail`, search/context actions, and global keyboard selection through that exact blocker before replacing the selected task. Real browser Back/`popstate` therefore cannot clear selection or unmount a deferred failure, and a conditional `beforeunload` listener requests the browser-native prompt for reload/tab/window close until settlement. While open, Task Details owns Escape and j/k task switching; app-global list and shortcut listeners are disabled so they cannot bypass the guard. Applied persistence-pending transitions once as an applied change while global lifecycle recovery remains visible. Focus is trapped in the exact marked dialog surface while open, including nested portal-owned date pickers. Below the desktop breakpoint the surface owns the full dynamic viewport; its header preserves Close and collapses secondary actions at the narrowest width, while one combined vertical scroll region makes content and metadata reachable without horizontal overflow at 320x240 and the 160x120 effective 200%-zoom viewport.

---

### SubtaskBlock.tsx

- **Path:** `src/ui/components/SubtaskBlock.tsx` (141 lines)
- **Purpose:** Renders an individual subtask row with semantic title editing, completion, open-details, and a dedicated sortable activator.
- **Key Exports:** `SubtaskBlock`, `SortableSubtaskBlock`
- **Props:**
  - `subtask: Task`
  - `onComplete, onDelete, onUpdate` -- callbacks
- **Key Dependencies:** `@dnd-kit/sortable`, `@dnd-kit/utilities`, `lucide-react`
- **Used By:** `SubtaskSection.tsx`
- **Notes:** Title editing, opening, completion, and drag activation are task-named sibling native controls rather than a pointer-only title. Compact controls are at least 24px with focus-visible treatment; hover-hidden actions also reveal on focus. Completion follows the awaited leaf contract with duplicate suppression, `aria-busy`, a local alert, and focused retry. `SortableSubtaskBlock` attaches listeners and `setActivatorNodeRef` only to the named reorder button.

---

### SubtaskSection.tsx

- **Path:** `src/ui/components/SubtaskSection.tsx` (267 lines)
- **Purpose:** Collapsible subtask list with DnD reordering, progress bar showing completion ratio, and inline "add subtask" input.
- **Key Exports:** `SubtaskSection`
- **Props:**
  - `parentId: string`
  - `subtasks: Task[]`
  - `onAdd?: (parentId, title) => void`
  - `onComplete?, onDelete?, onUpdate?, onReorder?` -- subtask action callbacks
- **Key Dependencies:** `@dnd-kit/core`, `@dnd-kit/sortable`, `SubtaskBlock.tsx`, `lucide-react`
- **Used By:** `TaskDetailPanel.tsx`, `TaskPage.tsx`
- **Notes:** The section preserves add/reorder drafts until acknowledgement and reports rejected outcomes locally. Its header button exposes `aria-expanded` and `aria-controls`; collapse applies `hidden` to the controlled list/add workflow so it remains resolvable and stateful while leaving tab and assistive-technology traversal. DnD uses pointer plus keyboard sensors, a dedicated activator per child, and explicit screen-reader keyboard instructions. Progress uses the accent color and shows the completed/total count. The revealed add-title input has a unique explicit label that identifies the owning task and the task-details workflow.

---

### InlineAddSubtask.tsx

- **Path:** `src/ui/components/InlineAddSubtask.tsx` (64 lines)
- **Purpose:** Inline input for creating subtasks directly within the TaskList tree view (not the detail panel).
- **Key Exports:** `InlineAddSubtask`
- **Props:**
  - `parentId: string`
  - `parentTitle: string` -- supplies the user-facing parent name for the add control and editor label
  - `depth: number`
  - `onAdd: (parentId: string, title: string) => Promise<TaskMutationOutcome<Task>>`
- **Key Dependencies:** `lucide-react` (Plus icon)
- **Used By:** `TaskList.tsx`
- **Notes:** Appears below expanded parent tasks. Its add control and title input have explicit parent-task-specific accessible names distinct from the task-details editor. It awaits create, suppresses duplicate submission, clears only for applied outcomes, and retains its title/editor/focus with a local alert on rejection.

---

### TaskMetadataSidebar.tsx

- **Path:** `src/ui/components/TaskMetadataSidebar.tsx` (331 lines)
- **Purpose:** Right sidebar within task detail views showing and editing all task metadata: status, due date/time, priority, tags, project, reminder, recurrence, and delete action.
- **Key Exports:** `TaskMetadataSidebar`
- **Props:**
  - `task: Task`
  - `projects: Project[]`
  - `onUpdate, onComplete, onDelete` -- callbacks
- **Key Dependencies:** `DatePicker.tsx`, `RecurrencePicker.tsx`, `TagsInput.tsx`, `lucide-react`
- **Used By:** `TaskDetailPanel.tsx`, `TaskPage.tsx`
- **Notes:** Metadata leaves await update outcomes. Date, reminder, recurrence, labels, duration, status, priority, and dread controls stay open or retain their draft/value and expose a local alert after rejection; only applied outcomes close transient editors. Pending controls are disabled. Reminder wall-time/DST resolution and default-offset behavior are unchanged. Delete confirmation remains open on rejection.

---

### OverdueSection.tsx

- **Path:** `src/ui/components/OverdueSection.tsx` (98 lines)
- **Purpose:** Shared overdue tasks section with expand/collapse, count badge, and per-task reschedule button. Extracted from duplicated code in Today.tsx and Upcoming.tsx.
- **Key Exports:** `OverdueSection`
- **Props:**
  - `tasks: Task[]` -- overdue tasks
  - `projects: Map<string, Project>` -- project lookup map
  - `onSelectTask: (id: string) => void`
  - `onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>`
  - `onReschedule: (taskId: string) => void`
  - `selectedTaskId?: string | null`
- **Key Dependencies:** `lucide-react` (AlertTriangle, ChevronDown, ChevronRight, Calendar), `core/types.js`
- **Used By:** `Today.tsx`, `Upcoming.tsx`
- **Notes:** The section/header expose native disclosure semantics. Each overdue row has sibling `Open task: {title}` and `Complete task: {title}` controls instead of a clickable container. Completion is awaited, duplicate activation is blocked while `aria-busy`, and rejection leaves a visible local alert plus focused retry; applied-persistence-pending is not retried.

---

## Settings Controls

### settings/components.tsx

- **Path:** `src/ui/views/settings/components.tsx`
- **Purpose:** Shared accessible form controls and row layout for Settings tabs.
- **Key Exports:** `SettingRow`, `SettingSelect`, `Toggle`, `SegmentedControl`, `ColorSwatchPicker`
- **Key Dependencies:** React `useId`/context and `lucide-react` for the selected-color mark.
- **Used By:** Essentials, Appearance, Advanced, AI, Data, and Extensions settings; `SegmentedControl` is also reused by Calendar.
- **Notes:** `SettingRow` associates visible labels/descriptions with its native control and supports group labels. `Toggle` requires a label and renders a native checkbox with checked/disabled state. `SegmentedControl` and `ColorSwatchPicker` render native radio groups, preserving arrow-key behavior and selected state. Accent swatches isolate the arbitrary raw hex on an `aria-hidden` decorative child; selection and focus use semantic surface/focus roles. `SettingSelect` uses a native labeled select. Dependent controls must pass `disabled`; visual opacity or `pointer-events` is not a substitute.

Extension cards and `plugin-browser/PluginSettingsPanel.tsx` use the same contract at the plugin boundary: built-in and plugin-defined boolean settings are native named checkboxes, plugin fields have `label`/`for` associations, and disclosure controls expose `aria-expanded`, `aria-controls`, and actual disabled state in restricted mode.

## Navigation Components

### Sidebar.tsx

- **Path:** `src/ui/components/Sidebar.tsx`
- **Purpose:** Main navigation sidebar with slot-based plugin view rendering. Groups core navigation, saved filters, favorite views/projects, project links, tool/plugin panels, and workspace actions.
- **Key Exports:** `Sidebar`
- **Props:**
  - `currentView: string`
  - `onNavigate: (view, id?) => void`
  - `onOpenSettings?: () => void`
  - `projects: Project[]`
  - `selectedProjectId: string | null`
  - `panels?: PanelInfo[]`
  - `pluginViews?: ViewInfo[]`
  - `selectedPluginViewId?: string | null`
  - `collapsed?: boolean, onToggleCollapsed?` -- sidebar collapse
  - `projectTaskCounts?: Map<string, number>`
  - `projectCompletedCounts?: Map<string, number>` -- for progress bars on project items
  - `onAddTask?, onSearch?` -- top action buttons
  - `inboxCount?, todayCount?` -- badge counts
  - `onOpenProjectModal?` -- add project button
  - `builtinPluginIds?: Set<string>` -- restricts navigation-slot views to built-in plugins
  - `savedFilters?: Array<{ id, name, query, color? }>` -- saved filter entries
  - `selectedFilterId?: string | null`
- **Key Dependencies:** `lucide-react`, `core/types.js`, `api/index.js` (PanelInfo, ViewInfo), `ProjectIcon.tsx`, `PluginIcon.tsx`
- **Used By:** `App.tsx`
- **Notes:** The core sidebar stays intentionally lean by default: built-in nav items cover Inbox, Today, Upcoming, and Filters & Labels. Advanced built-in experiences appear only when their built-in plugin is enabled. Plugin views are grouped by navigation, tools, and workspace slots. **My Views** renders the saved-filter coordinator's app-level authoritative snapshot, which advances after durable acknowledgement or a known committed-persistence-pending result; definite pre-commit failures therefore cannot add, update, or remove acknowledged links, even when the submitting management view unmounts before settlement. The coordinator retains the failed user draft/action and exact intended update-field patch for recovery on return without presenting it as applied navigation. Queued semantic retries compare that patch against its base at execution, preserve unrelated newer fields, and cannot overwrite/resurrect stale entries or create duplicate links. Pending durability guidance remains visible in the Filters & Labels management view while Sidebar continues to render the exact applied snapshot. Sortable item/section containers are presentation-only and never receive drag attributes or a tab stop; lazy DnD attaches pointer and keyboard activation to named 24px `Reorder …` buttons through `setActivatorNodeRef`. Every section toggle exposes `aria-expanded` and a stable `aria-controls` region. A `useId`-derived prefix namespaces favorite-view, favorite-project, project, saved-filter, tool, and nested project-child regions to the owning Sidebar instance, so concurrently mounted desktop and mobile sidebars never duplicate IDs and each control resolves inside its own navigation landmark. Project-parent toggles have project-specific expand/collapse names and control stable child-list regions. Collapsed content is removed from the DOM, and therefore from AT/tab traversal. New project remains a named 24px button. The expanded sidebar itself scrolls when height is constrained, keeping Workspace and Settings reachable. Collapsed mode shows icons with keyboard/hover tooltips. Badge counts and project progress remain available.

---

### BottomNavBar.tsx

- **Path:** `src/ui/components/BottomNavBar.tsx`
- **Purpose:** Mobile-only bottom navigation bar with Inbox, Today, Upcoming, Menu, and a center AI orb button that supports pointer long-press for voice mode.
- **Key Exports:** `BottomNavBar`
- **Props:**
  - `currentView: string`
  - `onNavigate: (view: string) => void`
  - `onMenuOpen: () => void`
  - `onOpenVoice: () => void`
  - `inboxCount?: number`
  - `todayCount?: number`
- **Key Dependencies:** `lucide-react`, `src/ui/i18n` labels
- **Used By:** `App.tsx`
- **Notes:** The center button uses a `setTimeout` for pointer long-press detection (400ms). Short tap or keyboard activation opens AI chat; pointer long-press opens voice mode. Labels are read through the i18n helper so the mobile nav is the representative migrated slice for the localization foundation.

---

### MobileDrawer.tsx

- **Path:** `src/ui/components/MobileDrawer.tsx`
- **Purpose:** Slide-in drawer overlay for mobile sidebar navigation. Wraps the Sidebar component.
- **Key Exports:** `MobileDrawer`
- **Props:**
  - `open: boolean`
  - `onClose: () => void`
  - `children: ReactNode`
- **Key Dependencies:** None (pure layout component)
- **Used By:** `App.tsx`
- **Notes:** Slides in from the left with a backdrop overlay, closes on backdrop click/Escape, and uses `useFocusTrap` for focus containment/restoration. The panel is clamped to the dynamic viewport in both axes and hides only panel overflow; its full-height Sidebar owns vertical scrolling. This keeps Settings reachable in a 320x240 display at 200% zoom.

---

### CommandPalette.tsx

- **Path:** `src/ui/components/CommandPalette.tsx`
- **Purpose:** Searchable command palette (triggered by Ctrl+K). Filters commands by query and supports keyboard navigation (arrow keys, Enter, Escape).
- **Key Exports:** `CommandPalette`
- **Props:**
  - `commands: { id, name, callback: () => void | Promise<void>, hotkey? }[]`
  - `isOpen: boolean`
  - `onClose: () => void`
- **Key Dependencies:** `lucide-react` (Search icon)
- **Used By:** `App.tsx`
- **Notes:** Case-insensitive matching on command names. Auto-focuses input on open and traps focus while open. Closes on Escape or backdrop click. Selection awaits async callbacks and closes only after success; a rejection stays contained, leaves the palette open, and appears in an assertive `role="alert"` with retry guidance instead of becoming an unhandled promise rejection.

---

### SearchModal.tsx

- **Path:** `src/ui/components/SearchModal.tsx`
- **Purpose:** Global task search modal. Searches task titles, descriptions, and tag names. Shows results grouped with keyboard navigation.
- **Key Exports:** `SearchModal`
- **Props:**
  - `isOpen: boolean`
  - `onClose: () => void`
  - `onSelectTask: (taskId) => void`
  - `tasks: Task[]`
  - `projects: Project[]`
- **Key Dependencies:** `lucide-react` (Search, X icons)
- **Used By:** `App.tsx`
- **Notes:** Highlights matching text in results. Keyboard navigation with arrow keys and Enter to select. Focus is trapped while open and restored on close. Closes on Escape. The icon-only clear button is labelled `Clear search` for assistive technology.

---

### Breadcrumb.tsx

- **Path:** `src/ui/components/Breadcrumb.tsx` (35 lines)
- **Purpose:** Breadcrumb navigation bar for project and task views. Shows Home icon + chevron-separated path segments.
- **Key Exports:** `Breadcrumb`
- **Props:**
  - `items: BreadcrumbItem[]` -- array of `{ label, onClick? }` segments
- **Key Dependencies:** `lucide-react` (Home, ChevronRight)
- **Used By:** `App.tsx` (rendered above view content for project and task views)
- **Notes:** Items with `onClick` are clickable links. Last item is rendered as plain text (current location). Home icon always links to inbox.

---

## AI Components

### AIChatPanel.tsx

- **Path:** `src/ui/components/AIChatPanel.tsx` (456 lines)
- **Purpose:** AI chat panel that operates in two modes: sidebar panel (default, 320px wide) and full view. Orchestrates SSE streaming, voice input (push-to-talk + VAD), voice call mode, session history, and delegates rendering of messages, input, and welcome state to extracted `chat/` sub-components.
- **Key Exports:** `AIChatPanel`
- **Props:**
  - `onClose: () => void`
  - `onOpenSettings: () => void`
  - `onSelectTask?: (taskId: string) => void`
  - `mode?: "panel" | "view"` -- display mode (default: "panel")
- **Key Dependencies:** `AIContext`, `VoiceContext`, `useVAD`, `useVoiceCall`, `VoiceCallOverlay.tsx`, `BrowserSTTProvider`, chat sub-components (`MessageBubble`, `TypingIndicator`, `ChatInput`, `WelcomeScreen`, `SuggestedActions`, `ChatHistory`) from `./chat/index.js`
- **Used By:** `App.tsx`
- **Notes:** After refactoring, this component focuses on state management and layout orchestration while delegating individual UI concerns to the `chat/` sub-components. Manages session history (create, switch, delete, rename), message restoration on mount, auto-scroll, TTS playback after AI responses, and browser STT recognition loop during voice calls. Auto-scroll uses smooth motion normally and immediate `auto` motion whenever the OS preference or app `reduce_animations` setting requests reduced motion. In view mode, renders a full-width layout with optional history sidebar. In panel mode, renders as a right-side panel on desktop and full-screen on mobile. Shows a "not configured" state with a Settings button when no AI provider is set up.

---

### Chat Components (`src/ui/components/chat/`)

Extracted sub-components used by `AIChatPanel.tsx`. Each handles a single concern of the chat UI. The barrel file `chat/index.ts` (13 lines) re-exports all components and the `ChatInputRef` type.

---

#### ChatHistory.tsx

- **Path:** `src/ui/components/chat/ChatHistory.tsx`
- **Purpose:** Session history sidebar/dropdown listing all chat sessions with relative timestamps, message counts, and inline rename/delete actions.
- **Key Exports:** `ChatHistory` (wrapped in `React.memo`)
- **Props:**
  - `sessions: ChatSessionInfo[]`
  - `activeSessionId: string | null`
  - `onNewChat: () => void`
  - `onSwitchSession: (sessionId: string) => void`
  - `onDeleteSession: (sessionId: string) => void`
  - `onRenameSession: (sessionId: string, title: string) => void`
  - `mode: "panel" | "view"` -- controls layout (sidebar with border in view mode, max-height dropdown in panel mode)
- **Key Dependencies:** `lucide-react` (Plus, Trash2, MessageSquare, Check, X, Pencil), `ChatSessionInfo` from `../../api/index.js`
- **Used By:** `AIChatPanel.tsx`
- **Notes:** Returns `null` when sessions list is empty. Each session entry shows title, relative time (e.g., "2h ago"), and message count. Inline rename uses an input with a visible focus ring, Enter to confirm, and Escape to cancel. Delete and rename buttons appear on hover via `group-hover` opacity. Includes internal `SessionEntry` component and `getRelativeTime` utility.

---

#### ChatInput.tsx

- **Path:** `src/ui/components/chat/ChatInput.tsx`
- **Purpose:** Chat message input form with send button, voice input button, and optional voice call button. Renders differently for panel and view modes.
- **Key Exports:** `ChatInput`, `ChatInputRef` (type)
- **Props:**
  - `onSubmit: (text: string) => void`
  - `isStreaming: boolean`
  - `mode: "panel" | "view"`
  - `voice: ReturnType<typeof useVoiceContext>`
  - `ttsAvailable: boolean`
  - `onVoiceResult: (text: string) => void`
  - `onStartCall?: () => void`
  - `showCallButton: boolean`
- **Key Dependencies:** `VoiceButton.tsx`, `lucide-react` (Send, Phone), `useVoiceContext` type from `../../context/VoiceContext.js`
- **Used By:** `AIChatPanel.tsx`
- **Notes:** Uses `forwardRef` with `useImperativeHandle` to expose a `focus()` method via `ChatInputRef`. View mode renders a larger, centered input with rounded-2xl styling and a visible focus ring. Panel mode renders a compact input with border. Auto-focuses after streaming ends. Submits on Enter, clears on success. Disabled while streaming. Icon-only send and voice-call controls use explicit accessible labels.

---

#### ChatToolResultCard.tsx

- **Path:** `src/ui/components/chat/ChatToolResultCard.tsx` (451 lines)
- **Purpose:** Rich visualization cards for AI tool results. Renders structured data from tool calls (workload charts, completion patterns, task lists, energy recommendations, etc.) as styled UI elements instead of raw JSON.
- **Key Exports:** `ChatToolResultCard` (wrapped in `React.memo`)
- **Props:**
  - `toolResults: { toolName: string; data: string }[]`
  - `onSelectTask?: (taskId: string) => void`
- **Key Dependencies:** `lucide-react` (ChevronDown, ChevronRight, CheckCircle2, AlertTriangle, Clock, Zap, Brain, Tag, FolderOpen)
- **Used By:** `MessageBubble.tsx`
- **Notes:** Dispatches to specialized visualization sub-components based on `toolName`:
  - `analyze_workload` -> `WorkloadChart` (horizontal bar chart with overloaded indicators)
  - `analyze_completion_patterns` -> `CompletionPatterns` (bar chart by day + top tags)
  - `get_energy_recommendations` -> `EnergyRecommendations` (quick wins + deep work pills)
  - `query_tasks` / `list_tasks` -> `TaskListCard` (expandable task list, click to navigate)
  - `break_down_task` -> `TaskBreakdown` (tree with subtask steps)
  - `check_overcommitment` -> `OvercommitmentStatus` (green/red status indicator)
  - `suggest_tags` -> `TagSuggestions` (colored tag pills)
  - `find_similar_tasks` / `check_duplicates` -> `SimilarTasks` (list with similarity %)
  - `list_projects` -> `ProjectList` (colored project pills)
  - `list_reminders` -> `ReminderList` (time + title list)
  - Returns `null` for unrecognized tools (falls back to badge display in `MessageBubble`). All cards use `animate-scale-fade-in` entrance animation.

---

#### MessageBubble.tsx

- **Path:** `src/ui/components/chat/MessageBubble.tsx` (231 lines)
- **Purpose:** Renders a single chat message (user, assistant, or error). Composes `ToolCallBadge`, `MarkdownMessage`, `ChatToolResultCard`, `ChatTaskCard`, and `MessageActions` for rich message display.
- **Key Exports:** `MessageBubble` (wrapped in `React.memo`)
- **Props:**
  - `message: AIChatMessage`
  - `onRetry?: () => void`
  - `onSelectTask?: (taskId: string) => void`
  - `isLatest?: boolean`
  - `isStreaming?: boolean`
  - `mode?: "panel" | "view"` -- affects avatar size (24/28px)
  - `messageIndex?: number`
  - `onEditAndResend?: (index: number, newText: string) => void`
  - `onRegenerate?: () => void`
- **Key Dependencies:** `ToolCallBadge.tsx`, `MarkdownMessage.tsx`, `ChatToolResultCard.tsx`, `ChatTaskCard.tsx`, `MessageActions.tsx`, `lucide-react` (AlertTriangle, RotateCcw, Bot), `AIChatMessage` from `../../api/index.js`
- **Used By:** `AIChatPanel.tsx`
- **Notes:** User messages render right-aligned with accent background. Assistant messages render left-aligned with Bot avatar and surface-tertiary background. Error messages are assertive `role="alert"` regions with red styling, category-specific guidance (including identity conflict, persistence, and lifecycle availability), and a retry button only when the outcome is safe to retry. Extracts inline task cards from `create_task`, `update_task`, `complete_task` tool calls via internal `extractTasksFromMessage` helper. Tool messages (`role === "tool"`) return null. Latest message gets `animate-message-enter` animation. Streaming indicator pulses the Bot avatar.

---

#### MarkdownMessage.tsx

- **Path:** `src/ui/components/chat/MarkdownMessage.tsx` (186 lines)
- **Purpose:** Renders AI response content as styled Markdown with custom components for code blocks, tables, blockquotes, collapsible details, and `junban://task/` deep links.
- **Key Exports:** `MarkdownMessage` (wrapped in `React.memo`)
- **Props:**
  - `content: string`
  - `onSelectTask?: (taskId: string) => void`
- **Key Dependencies:** `react-markdown`, `remark-gfm`, `lucide-react` (Check, Copy, ChevronDown, ChevronRight)
- **Used By:** `MessageBubble.tsx`
- **Notes:** Includes `CopyCodeButton` overlay on code blocks (appears on hover). `CollapsibleDetails` replaces native `<details>` with a styled toggle. Links starting with `junban://task/<id>` render as clickable buttons that call `onSelectTask`. External links open in new tab with `rel="noreferrer noopener"`. Custom URL transform preserves `junban://` scheme. Includes `extractTextFromChildren` recursive utility for extracting text from React children for the copy button.

---

#### MessageActions.tsx

- **Path:** `src/ui/components/chat/MessageActions.tsx` (119 lines)
- **Purpose:** Hover action toolbar for chat messages. Provides copy, edit-and-resend (user messages), and regenerate (last assistant message) actions.
- **Key Exports:** `MessageActions` (wrapped in `React.memo`)
- **Props:**
  - `message: AIChatMessage`
  - `isUser: boolean`
  - `isLastAssistant?: boolean`
  - `messageIndex?: number`
  - `onEditAndResend?: (index: number, newText: string) => void`
  - `onRegenerate?: () => void`
- **Key Dependencies:** `lucide-react` (Copy, Check, Pencil, RotateCcw, X, Send), `AIChatMessage` from `../../api/index.js`
- **Used By:** `MessageBubble.tsx`
- **Notes:** Renders as an absolutely-positioned toolbar that appears on hover via `group-hover:opacity-100`. Copy uses `navigator.clipboard` with 1.5s checkmark feedback. Edit mode replaces the toolbar with an inline input (Enter to submit, Escape to cancel). User messages show Copy + Edit; assistant messages show Copy + Regenerate (only on the last assistant message). Returns `null` if the message has no content.

---

#### SuggestedActions.tsx

- **Path:** `src/ui/components/chat/SuggestedActions.tsx` (65 lines)
- **Purpose:** Context-aware suggestion chips shown after assistant messages. Suggests follow-up actions based on which tools were invoked in the last response.
- **Key Exports:** `SuggestedActions` (wrapped in `React.memo`)
- **Props:**
  - `messages: AIChatMessage[]`
  - `onSend: (text: string) => void`
  - `isStreaming: boolean`
- **Key Dependencies:** `AIChatMessage` from `../../api/index.js`
- **Used By:** `AIChatPanel.tsx`
- **Notes:** Maps tool names to relevant follow-up suggestions (e.g., `create_task` -> "Break it down", "Set a reminder", "Show my tasks"). Falls back to default suggestions ("Plan my day", "What's overdue?", "Show my tasks") when no tool-specific match is found. Only renders after the last message is a non-error assistant message. Hidden while streaming or when messages list is empty. Chips have staggered `animate-fade-in` entrance animation (50ms delay per chip).

---

#### ToolCallBadge.tsx

- **Path:** `src/ui/components/chat/ToolCallBadge.tsx` (58 lines)
- **Purpose:** Compact pill badge displaying an AI tool call with an emoji icon and descriptive verb label. Parses tool arguments to show context (e.g., task title being created).
- **Key Exports:** `ToolCallBadge` (wrapped in `React.memo`), `TOOL_META`
- **Props:**
  - `name: string` -- tool name (e.g., "create_task")
  - `args: string` -- JSON string of tool arguments
- **Key Dependencies:** None (self-contained)
- **Used By:** `MessageBubble.tsx`
- **Notes:** `TOOL_META` maps known tool names to emoji + verb pairs (e.g., `create_task` -> "Creating", `analyze_workload` -> "Analyzing workload"). Falls back to the tool name with underscores replaced by spaces for unknown tools. Parses args JSON to extract contextual labels: shows task title if available, search query, or status filter.

---

#### TypingIndicator.tsx

- **Path:** `src/ui/components/chat/TypingIndicator.tsx`
- **Purpose:** Polite bounded typing/thinking status shown while the AI is generating a response. It announces a short static message while displaying a pulsing Bot avatar with a shimmer bar.
- **Key Exports:** `TypingIndicator` (wrapped in `React.memo`)
- **Props:**
  - `mode?: "panel" | "view"` -- controls avatar size (24/28px)
- **Key Dependencies:** `lucide-react` (Bot)
- **Used By:** `AIChatPanel.tsx`
- **Notes:** The container is an atomic `role="status"` polite live region. Avatar and shimmer visuals are `aria-hidden`; the shimmer uses semantic action tokens instead of the arbitrary raw accent. Forced-colors mode replaces its gradient and infinite animation with a visible `Highlight` fill and `CanvasText` border.

---

#### VoiceButton.tsx

- **Path:** `src/ui/components/chat/VoiceButton.tsx` (103 lines)
- **Purpose:** Push-to-talk voice input button with state-driven visual feedback. Handles both browser-native STT and external provider STT with audio recording.
- **Key Exports:** `VoiceButton`
- **Props:**
  - `onResult: (text: string) => void` -- callback with transcribed text
  - `disabled: boolean`
  - `voice: ReturnType<typeof useVoiceContext>`
- **Key Dependencies:** `lucide-react` (Mic, Loader2, Volume2), `BrowserSTTProvider` from `../../../ai/voice/adapters/browser-stt.js`, `createAudioRecorder` from `../../../ai/voice/audio-utils.js`, `useVoiceContext` type from `../../context/VoiceContext.js`
- **Used By:** `ChatInput.tsx`
- **Notes:** Returns `null` when voice mode is "off" or "vad". Four visual states: idle (muted border), listening (red pulse with glow shadow), transcribing (accent with spinner), speaking (green with pulse). Uses `BrowserSTTProvider.startLiveRecognition()` for browser STT, or `createAudioRecorder` + `voice.transcribeAudio()` for external providers. Toggle behavior -- click to start, click again to stop and transcribe.

---

#### WelcomeScreen.tsx

- **Path:** `src/ui/components/chat/WelcomeScreen.tsx` (141 lines)
- **Purpose:** Empty state / welcome screen shown when there are no chat messages. Displays a greeting, task summary stats, and quick-start suggestion buttons.
- **Key Exports:** `WelcomeScreen` (wrapped in `React.memo`)
- **Props:**
  - `mode: "panel" | "view"`
  - `onSend: (text: string) => void`
  - `isStreaming: boolean`
- **Key Dependencies:** `lucide-react` (Bot, AlertTriangle, CalendarDays, ListTodo), `useTaskContext` from `../../context/TaskContext.js`
- **Used By:** `AIChatPanel.tsx`
- **Notes:** Reads live task data via `useTaskContext` to compute overdue count, today count, and total pending count. View mode renders a large centered layout with Bot avatar (accent glow shadow), time-based greeting ("Good morning/afternoon/evening/night"), stat cards (overdue in red, today, pending), and a 2x2 grid of suggestion buttons with emojis. Panel mode renders a compact version with inline stat text and smaller suggestion pills. Includes internal `StatCard` sub-component and `getGreeting` utility.

---

### VoiceCallOverlay.tsx

- **Path:** `src/ui/components/VoiceCallOverlay.tsx` (90 lines)
- **Purpose:** In-call UI overlay shown within the AIChatPanel input area during a voice call. Displays a pulsing state indicator, call duration timer, optional grace period progress bar, and end call button.
- **Key Exports:** `VoiceCallOverlay`
- **Props:**
  - `callState: Exclude<CallState, "idle">` -- one of "greeting", "listening", "processing", "speaking"
  - `callDuration: number` -- seconds elapsed
  - `onEndCall: () => void`
  - `isInGracePeriod?: boolean` -- whether the VAD grace period is active
  - `gracePeriodProgress?: number` -- 0-1 progress of grace period
- **Key Dependencies:** `lucide-react` (PhoneOff), `CallState` type from `../hooks/useVoiceCall.js`
- **Used By:** `AIChatPanel.tsx`
- **Notes:** State-dependent colors: greeting=accent, listening=green, processing=accent, speaking=blue. When in grace period, label changes to "Waiting..." and a warning-colored progress bar is shown. Duration formatted as M:SS. Includes `data-testid` attributes for testing. Rendered inline in the input area (not a full-screen overlay).

---

### DailyPlanningModal.tsx

- **Path:** `src/ui/components/DailyPlanningModal.tsx`
- **Purpose:** AI-powered daily planning modal. Shows overdue tasks, today's tasks, and capacity info to help users plan their day.
- **Key Exports:** `DailyPlanningModal`
- **Props:**
  - `open: boolean`
  - `onComplete: () => void`
  - `tasks: Task[]`
  - `projects: Project[]`
  - `onUpdateTask: (id: string, updates: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>`
- **Key Dependencies:** `lucide-react` (AlertTriangle, ListChecks, Clock, Rocket), `format-date.ts`, `SettingsContext`, `useFocusTrap`
- **Used By:** `App.tsx`
- **Notes:** Portals to the root `body` as a named `role="dialog"`/`aria-modal="true"` focus scope with `useFocusTrap`; its layer sits above the Sidebar and below nested `z-50` modals. The full app shell is pointer-blocked, and the topmost focus scope alone owns Escape. It has an `aria-labelledby` title and `aria-busy` while a mutation is pending. Pending save blocks backdrop/Escape dismissal, route/history navigation, and `beforeunload`; unresolved state and later errors remain mounted, then focus the initiating retryable action. Async reschedule/finish settlements remain owned by the retained modal until they resolve. A polite live status announces saving while pending, and the primary action carries `data-autofocus`. At short viewports and 200% zoom, content reflows and the dialog body scrolls without hiding actions. Rejected mutations retain the modal, selections, and focus with an accessible local alert rather than closing.

---

### DailyReviewModal.tsx

- **Path:** `src/ui/components/DailyReviewModal.tsx`
- **Purpose:** AI-powered daily review modal. Summarizes completed tasks, shows what's rolling over, and celebrates progress.
- **Key Exports:** `DailyReviewModal`
- **Props:**
  - `open: boolean`
  - `onComplete: () => void`
  - `tasks: Task[]`
  - `onUpdateTask: (id: string, updates: UpdateTaskInput) => Promise<TaskMutationOutcome<Task>>`
- **Key Dependencies:** `lucide-react` (Trophy, ArrowRight, CalendarCheck, PartyPopper), `format-date.ts`, `useFocusTrap`
- **Used By:** `App.tsx`
- **Notes:** Portals to the root `body` as a named `role="dialog"`/`aria-modal="true"` focus scope with `useFocusTrap`; its layer sits above the Sidebar and below nested `z-50` modals. The full app shell is pointer-blocked, and the topmost focus scope alone owns Escape. It has an `aria-labelledby` title and `aria-busy` while a mutation is pending. Pending save blocks backdrop/Escape dismissal, route/history navigation, and `beforeunload`; unresolved state and later errors remain mounted, then focus the initiating retryable action. Async carry-over settlements remain owned by the retained modal until they resolve. A polite live status announces saving while pending, and the primary action carries `data-autofocus`. At short viewports and 200% zoom, content reflows and the dialog body scrolls without hiding actions. Rejected mutations retain the modal and focus with an accessible local alert rather than closing.

---

### ChatTaskCard.tsx

- **Path:** `src/ui/components/ChatTaskCard.tsx`
- **Purpose:** Compact task card rendered inline within AI chat messages when the AI creates, updates, or references a task. Shows task title, completion status, priority flag, due date, tags, and project.
- **Key Exports:** `ChatTaskCard`
- **Props:**
  - `task: { id: string; title: string; status?: string; priority?: number | null; dueDate?: string | null; tags?: { name: string; color?: string }[]; projectName?: string; projectColor?: string }`
  - `onClick?: (taskId: string) => void`
  - `onComplete?: (taskId: string) => void`
- **Key Dependencies:** `lucide-react` (CheckCircle2, Circle, Flag, Calendar)
- **Used By:** `MessageBubble.tsx`
- **Notes:** When supplied, open and completion callbacks render as separate sibling buttons rather than nested interactions. Both have task-specific accessible names, visible focus treatment, and at least 24px targets; completion keeps its optimistic state. Without a callback, the corresponding content is non-interactive. Priority uses the p1=error, p2=warning, p3=info, p4=muted map. Tags/project remain compact visual metadata. The entrance animation is globally suppressed under reduced motion.

---

## Plugin Components

### StructuredContentRenderer.tsx

- **Path:** `src/ui/components/StructuredContentRenderer.tsx`
- **Purpose:** JSON-to-React renderer for plugin structured content. Accepts a parsed root structure and renders interactive UI elements.
- **Key Exports:** `StructuredContentRenderer`
- **Props:**
  - `content: StructuredContent` -- parsed root structure `{ layout: "stack" | "center", elements: UIElement[] }`
  - `onCommand?: (commandId: string) => void | Promise<void>` -- callback for button clicks
- **Key Dependencies:** None (self-contained with Tailwind classes)
- **Used By:** `PluginView.tsx`
- **Notes:** Supports 7 UI primitives:
  - `text` — styled text with variants: title, subtitle, body, caption, mono
  - `badge` — rounded pill with colors: default, accent, success, warning, error
  - `progress` — progress bar with `value`/`max`, optional label and color
  - `button` — clickable button with variants: primary, secondary, ghost. Fires `onCommand(commandId)`
  - `divider` — horizontal rule
  - `row` — flex container with nested elements, configurable gap and justify
  - `spacer` — vertical spacing (sm=8px, md=16px, lg=24px)
    Unknown element types are silently skipped for forward compatibility. Recursive rendering uses the internal `RenderElement` component. Command buttons await the execution promise; rejected commands are contained in an assertive alert with a `Retry command` action.

---

### PluginBrowser.tsx

- **Path:** `src/ui/components/PluginBrowser.tsx`
- **Purpose:** Full-featured plugin browser modal for discovering, installing, uninstalling, enabling, and disabling community and built-in plugins. Master-detail layout with search, filtering, and plugin detail view.
- **Key Exports:** `PluginBrowser`
- **Props:**
  - `open: boolean`
  - `onClose: () => void`
- **Key Dependencies:** `lucide-react` (X, Search, Loader2, ArrowLeft), `api` from `../api/index.js`, URL sanitization utilities, `usePluginContext`, `useFocusTrap`, `useIsMobile`, and plugin-browser submodules (`merge-plugins`, `PluginListItem`, `PluginDetail`)
- **Used By:** `App.tsx`
- **Notes:** Opens as a named `aria-modal` centered modal (max 5xl, 90vh) on desktop with a two-panel layout: left panel (280px) has search input, filter tabs (All / Installed / Not Installed), and scrollable plugin list; right panel shows selected plugin detail. On mobile, renders a named full-screen modal with separate list and detail views (detail has back arrow navigation). Merges installed plugins with store plugins via `plugin-browser/merge-plugins.ts`. Fetches store data from `api.getPluginStore()` on open and renders a sanitized visible alert when the registry is malformed or unavailable instead of presenting the failure as an empty store. Install/uninstall/toggle mutation completion is separate from `PluginContext` reconciliation: an applied mutation whose refresh fails keeps the known list, disables stale mutation controls, and offers only **Retry refresh**. Store installation is enabled only when both `downloadUrl` and `sha256` are present, and both values are sent to the install API. Error messages display in a red banner within the detail panel. Plugin detail rendering lives in `plugin-browser/PluginDetail.tsx`; list rows live in `plugin-browser/PluginListItem.tsx`; shared gradient and formatting utilities live in `plugin-browser/gradient-utils.tsx`. Escape closes modal (or goes back on mobile). Auto-focuses search input on open.

---

### PluginCard.tsx

- **Path:** `src/ui/components/PluginCard.tsx`
- **Purpose:** Re-export facade and mode switcher for plugin cards. Store/settings card implementations and shared utilities live under `src/ui/components/plugin-browser/`.
- **Key Exports:** `PluginCard`, `PluginSettings`, `GradientBanner`, `getGradient`, `formatDownloads`, `hashString`, `GRADIENT_PALETTE` (type: `PluginCardProps = StoreCardProps | SettingsCardProps`)
- **Props (StoreCardProps -- mode "store"):**
  - `plugin: StorePluginInfo`
  - `expanded: boolean`
  - `onToggleExpand: () => void`
  - `installed: boolean`
  - `installing: boolean`
  - `uninstalling: boolean`
  - `onInstall: () => void`
  - `onUninstall: () => void`
  - `isBuiltin?: boolean`
  - `activating?: boolean`
  - `onActivate?: () => void`
- **Props (SettingsCardProps -- mode "settings"):**
  - `plugin: PluginInfo`
  - `expanded: boolean`
  - `onToggleExpand: () => void`
  - `toggling?: boolean`
  - `onToggle?: () => void`
  - `onRequestApproval?: () => void`
  - `onRevoke?: () => void`
  - `mutationDisabled?: boolean` -- disables mutations while the plugin snapshot awaits reconciliation
- **Key Dependencies:** `plugin-browser/StorePluginCard.tsx`, `plugin-browser/SettingsPluginCard.tsx`, `plugin-browser/PluginSettingsPanel.tsx`, and `plugin-browser/gradient-utils.tsx`
- **Used By:** `PluginBrowser.tsx` (utilities), `PluginsTab.tsx` (settings view)
- **Notes:** `PluginCard` delegates to `StorePluginCard` when `mode === "store"` and to `SettingsPluginCard` otherwise. `GradientBanner` renders a colored gradient header using a 12-color palette deterministically derived from the plugin ID via `hashString` and uses `PluginIcon` for token/custom icon rendering. `PluginSettings` fetches and manages per-plugin settings via `api.getPluginSettings()` / `api.updatePluginSetting()`, rendering text, number, boolean, and select inputs. Read failure replaces the loader with an alert and retry. A process-lifetime external store owns snapshots and serialized write tails independently for every plugin ID and setting key. A→B→A navigation, collapse, Settings close, and unmount/remount therefore rejoin the original pending write, keep its exact draft and disabled/`aria-busy` control, and expose its eventual rejection for exact retry; another plugin's load or write settlement cannot clear or overwrite it. Store mode cards show install/uninstall/activate buttons, tags, download count, and version. Settings mode cards show enable/disable toggle (for built-in), permission approval/revoke buttons (for community), and inline settings. Both modes have expandable detail sections with permissions display and repository links.

---

## Forms & Modals

### CalendarTaskCard.tsx

- **Path:** `src/ui/views/calendar/CalendarTaskCard.tsx`
- **Purpose:** Shared noninteractive task card for Calendar Day and Week views.
- **Key Exports:** `CalendarTaskCard`
- **Key Dependencies:** `useId`, `useTaskCompletion`, `lucide-react`
- **Used By:** `CalendarDayView.tsx`, `CalendarWeekView.tsx`
- **Notes:** The card contains valid phrasing content only and exposes named sibling native buttons **Open task: {title}** and **Complete task: {title}** (or **Mark task incomplete: {title}**). Controls are at least 24px, with a 32px Day/mobile target. Width, color, and opacity transitions are explicit and honor reduced motion. Completion is single-flight, disabled, and `aria-busy` while pending; rejection retains a local alert and focuses **Retry**. Applied-persistence-pending is treated as applied and is never domain-retried. The stable `useId`-derived alert ID remains associated through Day/Week rendering.

---

### DatePicker.tsx

- **Path:** `src/ui/components/DatePicker.tsx`
- **Purpose:** Calendar picker with quick-select options (Today, Tomorrow, Next week, No date) and an optional local date/time editor.
- **Key Exports:** `DatePicker`
- **Props:**
  - `value: string | null` -- committed date or absolute ISO instant
  - `onChange: (date: string | null, metadata: DatePickerChangeMetadata) => Promise<TaskMutationOutcome<unknown>>` -- also receives the selected local wall time and whether it is later than local midnight
  - `onClose: () => void`
  - `showTime?: boolean`
  - `defaultValue?: string` -- initial absolute instant for a new date/time draft only
  - `triggerRef?`, `fixedPosition?` -- portal positioning inputs
  - `returnFocusTarget?: HTMLElement | null` -- explicit restoration target for a context-menu launcher that disappears
  - `portalTarget?: HTMLElement | null` -- owning modal subtree captured by a trigger before the picker opens
- **Key Dependencies:** `ui/utils/local-wall-time.ts`, `useClickOutside.ts`, `useFocusTrap.ts`
- **Used By:** task item date controls, task metadata, and context-menu custom date/reminder flows
- **Notes:** Date-only mode retains immediate selection. Date/time mode is an `aria-modal` dialog with a focus trap and explicit draft/apply behavior. The picker awaits an async mutation result, disables duplicate activation, and closes only for applied outcomes; rejection retains the exact date/time/DST draft and restores action focus with a local alert. Escape, outside press, and Cancel are guarded while a mutation is unresolved and announce save-in-progress feedback instead of unmounting the pending selection or its later failure. Nested picker Escape handling remains inside the owning task-detail modal. Stored reminder values remain absolute UTC instants; DST gaps and repeated-time disambiguation are unchanged.

---

### RecurrencePicker.tsx

- **Path:** `src/ui/components/RecurrencePicker.tsx` (131 lines)
- **Purpose:** Recurrence rule picker with preset options (daily, weekly, monthly, weekdays) and a custom "every N days/weeks" editor.
- **Key Exports:** `RecurrencePicker`
- **Props:**
  - `value?: string` -- current recurrence rule string
  - `onChange: (rule: string | null) => Promise<TaskMutationOutcome<unknown>>`
  - `onClose: () => void`
- **Key Dependencies:** `lucide-react` (Repeat, X icons)
- **Used By:** `TaskMetadataSidebar.tsx`
- **Notes:** Returns rule strings like `"daily"`, `"weekly"`, `"every 3 days"`, `"weekdays"`. The picker closes only after an applied update; rejected presets/custom rules retain the editor and draft with accessible feedback.

---

### TagsInput.tsx

- **Path:** `src/ui/components/TagsInput.tsx` (145 lines)
- **Purpose:** Tag input field with autocomplete suggestions dropdown and colored tag chips.
- **Key Exports:** `TagsInput`
- **Props:**
  - `tags: { id, name, color }[]` -- currently attached tags
  - `allTags: { id, name, color }[]` -- available tags for autocomplete
  - `onChange: (tags) => Promise<TaskMutationOutcome<unknown>>`
  - `onClose: () => void`
- **Key Dependencies:** `lucide-react` (X, Tag icons)
- **Used By:** `TaskMetadataSidebar.tsx`, `BulkActionBar.tsx`
- **Notes:** Creates new tags on Enter if no match found. Autocomplete filters existing tags. Raw tag colors are preserved only in `aria-hidden` swatches; chip text/background/boundaries use semantic theme tokens for 4.5:1 text and 3:1 boundary contrast. Add/remove waits for the outcome; rejection keeps the authoritative chips plus the add draft/suggestions/focus and reports a local error.

---

### TemplateSelector.tsx

- **Path:** `src/ui/components/TemplateSelector.tsx` (206 lines)
- **Purpose:** Template browser and variable form modal. Lists available templates, and when selected shows a form for any `{{variable}}` placeholders before instantiation.
- **Key Exports:** `TemplateSelector`
- **Props:**
  - `open: boolean`
  - `onClose: () => void`
  - `onSelectTemplate: (templateId, variables?) => void`
  - `templates: TaskTemplate[]`
- **Key Dependencies:** `lucide-react` (FileText, X icons), `core/types.js`
- **Used By:** `App.tsx`
- **Notes:** Extracts variable names from title/description using `{{varName}}` regex. Shows variable input form before confirming. Empty variable list skips the form step.

---

### AddProjectModal.tsx

- **Path:** `src/ui/components/AddProjectModal.tsx` (181 lines)
- **Purpose:** Modal dialog for creating a new project with name, emoji icon, and color picker.
- **Key Exports:** `AddProjectModal`
- **Props:**
  - `open: boolean`
  - `onClose: () => void`
  - `onSubmit: (name, color, icon) => void`
- **Key Dependencies:** `lucide-react` (X, Check icons), `DEFAULT_PROJECT_COLORS` from `config/defaults.js`
- **Used By:** `App.tsx`
- **Notes:** Name has 120 character limit with counter. Emoji input limited to 2 characters. 8 preset colors with check mark on selected. Blue selected by default. Auto-focuses name input on open and traps focus while open. Closes on Escape or backdrop click.

---

### ProjectIcon.tsx

- **Path:** `src/ui/components/ProjectIcon.tsx`
- **Purpose:** Shared project icon renderer. Converts known project icon string tokens to Lucide icons, falls back to custom emoji/text, and renders a color dot when no icon is set.
- **Key Exports:** `ProjectIcon`
- **Props:** `icon`, `color`, optional sizing/class props
- **Key Dependencies:** `lucide-react`
- **Used By:** `ProjectTree.tsx`, `ProjectHeader.tsx`
- **Notes:** Supports common tokens like `rocket`, `briefcase`, `work`, `home`, `personal`, `folder`, `calendar`, `star`, `heart`, `users`, and `zap`.

---

### PluginIcon.tsx

- **Path:** `src/ui/components/PluginIcon.tsx`
- **Purpose:** Shared plugin icon renderer. Converts known plugin icon string tokens to Lucide icons, falls back to the puzzle icon when no icon is set, and preserves unknown custom emoji/text icons for third-party plugins.
- **Key Exports:** `PluginIcon`
- **Props:** `icon`, optional `size`, `className`, `iconClassName`, `textClassName`, and `fallback`
- **Key Dependencies:** `lucide-react`
- **Used By:** `Sidebar.tsx`, sidebar primitives, `StatusBar.tsx`, `PluginBrowser.tsx` internals, and plugin card gradient banners
- **Notes:** Supports built-in tokens `timer`, `calendar`, `calendar-days`, `bar-chart`, `bar-chart-3`, `check-circle`, `check-circle-2`, `columns`, `compass`, `lightbulb`, `list`, `play`, `puzzle`, `target`, `x-circle`, and `zap`.

---

### PermissionDialog.tsx

- **Path:** `src/ui/components/PermissionDialog.tsx` (83 lines)
- **Purpose:** Plugin permission approval dialog. Shows the list of permissions a plugin requests and lets the user approve or deny.
- **Key Exports:** `PermissionDialog`
- **Props:**
  - `pluginName: string`
  - `permissions: string[]`
  - `onApprove: (permissions: string[]) => void`
  - `onCancel: () => void`
- **Key Dependencies:** `lucide-react` (Shield, X icons)
- **Used By:** `PluginsTab.tsx` (settings)
- **Notes:** Permissions shown as monospace badges. Approve sends the full permission list; there is no partial approval.

---

### ConfirmDialog.tsx

- **Path:** `src/ui/components/ConfirmDialog.tsx` (102 lines)
- **Purpose:** Reusable styled confirmation dialog with "danger" and "default" variants.
- **Key Exports:** `ConfirmDialog`
- **Props:**
  - `open: boolean`
  - `title: string`
  - `message: string`
  - `confirmLabel?: string`
  - `cancelLabel?: string`
  - `variant?: "danger" | "default"`
  - `onConfirm: () => void`
  - `onCancel: () => void`
- **Key Dependencies:** `lucide-react` (AlertTriangle icon for danger variant)
- **Used By:** `App.tsx` (task deletion confirmation when `confirm_delete` setting is enabled)
- **Notes:** Danger variant shows red confirm button and warning icon. Entrance animation with zoom-in effect. Focus is trapped while open and restored on close. Closes on Escape.

---

### QuickAddModal.tsx

- **Path:** `src/ui/components/QuickAddModal.tsx` (65 lines)
- **Purpose:** Quick-add task modal triggered by keyboard shortcut (Ctrl+N or `q`). Centered overlay with TaskInput.
- **Key Exports:** `QuickAddModal`
- **Props:**
  - `open: boolean`
  - `onClose: () => void`
  - `onCreateTask: (input, mutation?: { idempotencyKey }) => Promise<TaskMutationOutcome<Task>>`
- **Key Dependencies:** `TaskInput.tsx`
- **Used By:** `App.tsx`
- **Notes:** Auto-focuses input on open. Create is awaited; the modal cannot dismiss during submission and closes only for applied outcomes. Rejection retains modal, draft, focus, stable retry identity, and adjacent TaskInput feedback.

---

### ContextMenu.tsx

- **Path:** `src/ui/components/ContextMenu.tsx` (182 lines)
- **Purpose:** Generic right-click context menu with submenu support and full keyboard navigation.
- **Key Exports:** `ContextMenu`, `ContextMenuItem` (interface)
- **Props:**
  - `items: ContextMenuItem[]` -- menu items with label, icon?, onClick?, submenu?, and optional `focusDestination`
  - `position: { x: number; y: number }` -- screen coordinates
  - `returnFocusTarget?: HTMLElement | null` -- launcher captured before the menu takes focus
  - `onClose: () => void`
- **Key Dependencies:** None
- **Used By:** `App.tsx` (renders the menu with task-specific items), `TaskItem.tsx` (fires onContextMenu on right-click)
- **Notes:** Item actions may return `Promise<TaskMutationOutcome<unknown>>`. The menu disables duplicate activation while awaiting, closes only after an applied outcome, and retains the menu/submenu/focus with an accessible local error on rejection. Non-mutation synchronous actions retain immediate close behavior. Custom date/reminder actions still set `focusDestination` so DatePicker owns focus.

---

### OnboardingModal.tsx

- **Path:** `src/ui/components/OnboardingModal.tsx`
- **Purpose:** Five-step first-run wizard for theme/accent, feature preset, optional AI setup, and readiness.
- **Key Exports:** `OnboardingModal`
- **Props:**
  - `open: boolean`
  - `onComplete: () => void`
  - `onRequestOpenSettings?: (tab: string) => void`
  - `onRequestOpenServerConnectionSettings?: () => void` -- opens Settings > Data so an operator can fix a server connection that blocked the finish step, without persisting onboarding completion
  - `onInertRemoved?: () => void` -- signals that the modal's `inert`/`aria-hidden` isolation cleanup has run, so an ordered Settings handoff can proceed only after the onboarding scope has released the document
- **Key Dependencies:** `SettingsContext`, plugin permission and app-setting APIs, onboarding step modules
- **Used By:** `AppModals.tsx` after `App.tsx` checks `onboarding_completed`
- **Notes:** The app opens or closes this wizard only after an acknowledged `onboarding_completed` read; only the persisted string `true` closes it, and read failure leaves setup undecided with an app-level Retry instead of silently skipping setup. It is one named `aria-modal` dialog with an exact focus trap/restoration target, body scroll lock, and sibling `inert`/`aria-hidden` isolation. Responsive padding, wrapping step cards, a dynamic-viewport clamp, and dialog-owned vertical scrolling keep **Get Started** and every later step reachable at 320x240 and the 160x120 effective 200%-zoom viewport. Completion awaits every preset/accent write and every required built-in plugin approval, then persists `onboarding_completed` last. Any rejected operation keeps the wizard open with selections intact and an actionable **Retry setup** alert; `onComplete` is never called for partial setup. In-flight attempts are fenced across close/unmount and StrictMode cleanup. When the finish step fails, the wizard offers **Open Server Connection settings**; activating it suspends onboarding without writing the completion marker. `App` performs an ordered, non-inert handoff: it waits for the modal's `onInertRemoved` cleanup before opening Settings on the Data tab, so the two focus scopes never overlap. A one-shot focus intent crosses `App` → `AppModals` → `Settings` → the lazy Data tab: fresh local browser configuration focuses the **Remote server** radio, while an already visible remote/Tauri-development token input receives focus. The intent is consumed after focus and reset on close/normal opening. The still-uncompleted wizard is kept mounted (hidden) and restored on the following frame after Settings closes, so setup resumes exactly where it left off. Operator recovery does not expose or embed tokens; the Data tab's Server Connection controls remain the single place to enter or rotate a token.

---

## UI Chrome

### AppLayout.tsx

- **Path:** `src/ui/app/AppLayout.tsx`
- **Purpose:** Composes global navigation, the main task view, bulk controls, detail surfaces, and mobile chrome.
- **Task read-state behavior:** Before any snapshot loads, it renders `ViewSkeleton`; an initial `loadError` replaces the empty task surface with diagnostics guidance and an explicit **Retry** button. Once `hasLoaded` is true, a later `refreshError` is shown as a non-destructive alert above the still-rendered last-known task content, with its own **Retry** action. Mutation failures are not routed through this initial-load UI.
- **Accessibility:** The skip link targets the single focusable `#main-content` landmark, and route changes focus that landmark without scrolling. AppLayout is also the persistent focus owner for successful bulk actions: after selection clears and the transient BulkActionBar unmounts, it focuses a still-rendered task-title control captured before the mutation, or the programmatically focusable main landmark when no valid task remains. Removed, hidden, inert, and disabled targets are never focused.

---

### BulkActionBar.tsx

- **Path:** `src/ui/components/BulkActionBar.tsx`
- **Purpose:** Sticky action bar shown when multiple tasks are selected. Provides Complete, Delete, Move (to project), and Tag bulk operations.
- **Key Exports:** `BulkActionBar`
- **Props:**
  - `selectedCount: number`
  - `onComplete: () => void`
  - `onDelete: () => void`
  - `onMove: (projectId) => void`
  - `onTag: (tagNames) => void`
  - `onClear: () => void`
  - `projects: Project[]`
  - `allTags: { id, name, color }[]`
- **Key Dependencies:** `lucide-react`, dropdown menus for project/tag selection
- **Used By:** `App.tsx`
- **Notes:** Shows selected count and complete/delete/move/tag actions. The app-lifetime bulk hook, not this transient bar, owns each exact unresolved attempt, pending state, error, and retry closure. During pending work the app blocks route/history navigation, unload, and selected-task replacement; selection and the bar remain mounted, or the shared recovery host exposes the same pending/error action if the bar is absent. Rejection retains selection and the open project menu or tag draft, then restores the exact initiating control only after it is enabled and the alert is rendered; disconnected, hidden, inert, and disabled targets are ignored. Applied outcomes, including committed-persistence-pending, clear selection and unmount the bar exactly once; AppLayout then restores focus to a stable remaining task control or `#main-content` without repeating the domain action. The named bar wraps its controls at 320px and uses compact, still-named icon actions at 160px; no action row or destination menu creates horizontal overflow, and Clear selection remains at least 24 by 24 CSS pixels.

---

### FAB.tsx

- **Path:** `src/ui/components/FAB.tsx` (17 lines)
- **Purpose:** Mobile floating action button for adding tasks.
- **Key Exports:** `FAB`
- **Props:**
  - `onClick: () => void`
- **Key Dependencies:** `lucide-react` (Plus icon)
- **Used By:** `App.tsx` (mobile layout only)
- **Notes:** Fixed position, bottom-right, above the BottomNavBar. Uses accent background color.

---

### FocusMode.tsx

- **Path:** `src/ui/components/FocusMode.tsx` (400 lines)
- **Purpose:** Full-screen single-task focus mode. Shows one task at a time with large display, keyboard shortcuts for completion and navigation.
- **Key Exports:** `FocusMode`
- **Props:**
  - `tasks: Task[]`
  - `onComplete: (id) => Promise<TaskMutationOutcome<Task>>`
  - `onClose: () => void`
  - `onPendingChange?: (pending: boolean) => void`
- **Key Dependencies:** `lucide-react`, `core/types.js`
- **Used By:** `App.tsx`
- **Notes:** Keyboard shortcuts: Space to complete, N for next, P for previous, Escape to exit. Shortcut ownership is key-specific: interactive/editable controls retain native Space, while N/P/Escape remain available from focused Focus Mode buttons; editable origins retain typing, arrow navigation remains non-interactive-only, and canceled/modified/repeated/composing events are ignored. The handler runs only while Focus Mode is the topmost focus trap, preserving nested-modal ownership. Completion is awaited; before its focused controls are disabled, focus moves to the programmatically focusable dialog fallback. While unresolved, Complete, Previous, Skip, Escape/Exit, route navigation, and parent unmount are guarded, the dialog/control expose `aria-busy`, real Tab/Shift+Tab cannot escape when no child action is enabled, and a live save-status message explains the lock. Portaled recovery notices remain in the active loop, and a later nested topmost dialog keeps focus even if completion settles underneath it. Rejection keeps the same task/current index, restores Complete focus when Focus Mode owns the topmost trap, and remains retryable. A committed-persistence-pending outcome advances once as applied rather than repeating the domain mutation. The full-screen surface is clamped to the dynamic viewport, owns vertical scrolling, wraps long content, and stacks Previous/Complete/Skip below 640px so Exit and every footer action remain reachable at 320x240 and a 160x120 effective CSS viewport. The sub-task checklist is a named native list whose visually hidden status text announces each child as completed or pending instead of relying on the dot and line-through. The priority label uses semantic text/boundary colors with only its `aria-hidden` dot retaining the raw priority color, and Complete uses the contrast-safe filled-action token pair across every theme/accent.

---

### QueryBar.tsx

- **Path:** `src/ui/components/QueryBar.tsx` (177 lines)
- **Purpose:** Search and filter bar with debounced query parsing and suggestions dropdown.
- **Key Exports:** `QueryBar`
- **Props:**
  - `value: string`
  - `onChange: (query) => void`
  - `placeholder?: string`
  - `suggestions?: string[]`
- **Key Dependencies:** `lucide-react` (Search, X icons)
- **Used By:** `FiltersLabels.tsx`
- **Notes:** 200ms debounced onChange. Suggestions dropdown appears below. Supports filter syntax like `priority:p1`, `tag:work`, `project:inbox`.

---

### StatusBar.tsx

- **Path:** `src/ui/components/StatusBar.tsx`
- **Purpose:** Bottom status bar displaying plugin-registered status bar items.
- **Key Exports:** `StatusBar`
- **Props:** None
- **Key Dependencies:** `usePluginContext`, `useDirectServices`, `apiFetch`, `BASE`, and `PluginIcon.tsx`
- **Used By:** `App.tsx`
- **Notes:** Reads status items from `usePluginContext()`. Each item renders its icon through `PluginIcon.tsx` so supported tokens become Lucide icons and custom emoji/text remains supported. Direct-services items can invoke an in-memory `onClick`; REST-backed items fire a POST to the status-bar click endpoint. The bar keeps a hidden spacer when there are no items so layout height remains stable.

---

### PluginPanel.tsx

- **Path:** `src/ui/components/PluginPanel.tsx` (17 lines)
- **Purpose:** Container for rendering plugin sidebar panel content.
- **Key Exports:** `PluginPanel`
- **Props:**
  - `panel: PanelInfo`
- **Key Dependencies:** `api/index.js` (PanelInfo type)
- **Used By:** `Sidebar.tsx`
- **Notes:** Renders panel icon, title, and content as text. Minimal wrapper component.

---

### Toast.tsx

- **Path:** `src/ui/components/Toast.tsx`
- **Purpose:** Accessible queued alert surface with an optional action button (used for undo, reminder task opening, nudges, and delivery feedback).
- **Key Exports:** `Toast`
- **Props:**
  - `id: string` -- stable queue identity
  - `message: string`
  - `actionLabel?: string`
  - `onAction?: () => void | Promise<void>`
  - `onDismiss: (id: string) => void` -- removes this toast only
  - `onActionPendingChange?: (id: string, pending: boolean) => void` -- lets the queue guard external removal
  - `duration?: number` -- milliseconds for non-actionable feedback (default 5000)
  - `returnFocusTarget?: HTMLElement | null` -- queue-time focus fallback
- **Key Dependencies:** `RecoveryNoticeContext.tsx` focus-owned portal
- **Used By:** `App.tsx` (via UndoContext)
- **Notes:** Uses `role="alert"` with assertive, atomic live-region semantics and exposes a labeled dismiss control. The same stable toast node is portaled into the exact topmost active `data-focus-trap-active` scope, including Settings and nested dialogs, then falls back globally under `body`; this keeps Undo/Redo/View in the active tab loop without changing queue identity or action semantics. Non-actionable feedback may auto-dismiss; actionable toasts remain until the user acts or dismisses them. While an async action is pending, both Action and Dismiss are disabled, repeat activation and queue-side removal are guarded, and `aria-busy` remains exposed. Fulfillment dismisses only that stable toast ID. Rejection or ambiguous failure leaves the exact action visible/enabled with a bounded error and focused retry. After dismiss/success, focus stays on a stable control in the current topmost trap; only when no trap exists may the connected queue-time origin be restored, with a global app fallback preventing `body` focus. Toast text/actions use the inverse surface pair. `UndoContext` preserves FIFO order and binds Redo to the exact stack token; rejected redo keeps both the action toast and redo entry.

---

### ErrorBoundary.tsx

- **Path:** `src/ui/components/ErrorBoundary.tsx` (57 lines)
- **Purpose:** React class component error boundary. Catches render errors and displays a fallback UI with reset button.
- **Key Exports:** `ErrorBoundary`
- **Props:**
  - `children: ReactNode`
  - `fallback?: ReactNode` -- optional custom fallback
- **Key Dependencies:** None
- **Used By:** `App.tsx` (wraps the entire app)
- **Notes:** Shows error message and stack trace in development. "Try Again" button resets the error state. Class component (required by React error boundary API).

---

### EmptyState.tsx

- **Path:** `src/ui/components/EmptyState.tsx` (26 lines)
- **Purpose:** Reusable empty state component with centered layout, icon, title, optional description, and optional action button.
- **Key Exports:** `EmptyState`
- **Props:**
  - `icon: ReactNode` -- icon element (typically from lucide-react)
  - `title: string`
  - `description?: string`
  - `action?: { label: string; onClick: () => void }`
- **Key Dependencies:** None
- **Used By:** `Completed.tsx`, `FiltersLabels.tsx`, `TaskList.tsx`
- **Notes:** Standardized empty state layout: icon (40px, opacity-50), title, description, optional CTA button with accent styling.

---

### Skeleton.tsx

- **Path:** `src/ui/components/Skeleton.tsx`
- **Purpose:** Skeleton loading placeholder components for initial app load state and lazy view transitions.
- **Key Exports:** `SkeletonLine`, `SkeletonTaskItem`, `SkeletonTaskList`, `ViewSkeleton`
- **Props:**
  - `SkeletonLine`: `width?: string` -- CSS width (default "100%")
  - `SkeletonTaskItem`: none
  - `SkeletonTaskList`: `count?: number` -- number of skeleton rows (default 5)
  - `ViewSkeleton`: `view: View` -- adapts the shell to the current route
- **Key Dependencies:** `useRouting.ts` types
- **Used By:** `AppLayout.tsx`, `ViewRenderer.tsx`
- **Notes:** Uses `animate-pulse` with `bg-surface-tertiary`. Has `aria-busy="true"` and `role="status"` for accessibility. `ViewSkeleton` renders a header, input bar, task list shell, and optional side cards keyed to the active view so route changes never fall back to plain text while lazy chunks load.

---

### CompletionRing.tsx

- **Path:** `src/ui/components/CompletionRing.tsx` (48 lines)
- **Purpose:** SVG circle progress indicator showing task completion ratio.
- **Key Exports:** `CompletionRing`
- **Props:**
  - `completed: number` -- number of completed tasks
  - `total: number` -- total number of tasks
  - `size?: number` -- diameter in pixels (default 32)
- **Key Dependencies:** None
- **Used By:** `Today.tsx` (header), `Project.tsx` (project header)
- **Notes:** Uses SVG `stroke-dasharray` / `stroke-dashoffset` for the progress arc. Shows `completed/total` text. Includes `aria-label` for accessibility. Track color: `surface-tertiary`, progress color: `accent`.

---

### ChordIndicator.tsx

- **Path:** `src/ui/components/ChordIndicator.tsx` (30 lines)
- **Purpose:** Small floating pill at the bottom of the screen that displays the pending chord key while the user is mid-chord (e.g., pressed "g", waiting for the second key).
- **Key Exports:** `ChordIndicator`
- **Props:** None
- **Key Dependencies:** `useSyncExternalStore` (React), `shortcutManager` singleton from `shortcutManagerInstance.js`
- **Used By:** `App.tsx`
- **Notes:** Uses `useSyncExternalStore` to subscribe to `shortcutManager.onChordChange()` and read `shortcutManager.getPendingChord()`. Returns `null` when no chord is pending. Renders a fixed-position pill (`bottom-20`, horizontally centered, `z-50`) with a styled `<kbd>` element showing the pending key in uppercase and a "then ..." hint. Uses `animate-fade-in` entrance animation.

---

## Gamification & Motivation Components

### DreadLevelSelector.tsx

- **Path:** `src/ui/components/DreadLevelSelector.tsx` (99 lines)
- **Purpose:** 5-level dread rating selector using frog icons. Allows users to rate how much they dread a task on a scale of 1 (low) to 5 (maximum dread).
- **Key Exports:** `DreadLevelSelector`, `FrogIcon`, `getDreadLevelColor`
- **Props:**
  - `value: number | null` -- current dread level (1-5 or null)
  - `onChange: (level: number | null) => void` -- callback when level changes
  - `size?: number` -- icon size in pixels (default 16)
- **Key Dependencies:** None (pure SVG)
- **Used By:** `TaskDetailPanel.tsx`, `TaskMetadataSidebar.tsx`
- **Notes:** Color scale from green (1) through yellow, orange, red to dark red (5). Each level has a label (e.g., "Low dread", "Maximum dread"). Clicking the active level deselects it (sets null). `FrogIcon` and `getDreadLevelColor` are exported for reuse by `EatTheFrog.tsx`.

---

### EatTheFrog.tsx

- **Path:** `src/ui/components/EatTheFrog.tsx` (134 lines)
- **Purpose:** Displays the highest-dread pending task as a prominent card in the Today view, encouraging users to tackle their most dreaded task first.
- **Key Exports:** `EatTheFrog`, `selectFrogTask`
- **Props:**
  - `tasks: Task[]` -- all tasks to search for the frog
  - `onToggleTask: (id: string) => Promise<TaskMutationOutcome<Task>>` -- complete the frog task
  - `onSelectTask: (id: string) => void` -- navigate to task detail
- **Key Dependencies:** `FrogIcon`, `getDreadLevelColor` from `DreadLevelSelector.tsx`, `lucide-react` (Check)
- **Used By:** `Today.tsx`
- **Notes:** `selectFrogTask` picks the highest-dread pending task, breaking ties by earliest due date then alphabetical title. Success copy and delayed dismissal occur only after applied completion; rejection displays a local error and never celebrates.

---

### TaskJar.tsx

- **Path:** `src/ui/components/TaskJar.tsx` (203 lines)
- **Purpose:** Random task picker with a slot-machine-style animation. Helps users overcome decision paralysis by randomly selecting a task from today's pool.
- **Key Exports:** `TaskJar`, `buildJarPool`, `pickRandom`
- **Props:**
  - `tasks: Task[]` -- all tasks (filtered internally to pending + due today/overdue)
  - `onSelectTask: (id: string) => void` -- navigate to the selected task
- **Key Dependencies:** `lucide-react` (Dices, X), `toDateKey` from `utils/format-date.js`, `useReducedMotion`
- **Used By:** `Today.tsx`
- **Notes:** `buildJarPool` filters to pending tasks due today or overdue. `pickRandom` selects a random task excluding the current one. Slot-machine JavaScript/CSS animation cycles through task titles before landing on the chosen one only when motion is allowed. Either OS `prefers-reduced-motion` or the app Reduce animations setting cancels an in-flight cycle and reveals the selected task immediately; a reduced-motion selection schedules no animation timer. Dismiss button (X) closes the jar. Button disabled when pool is empty. Buttons expose focus-visible outlines for keyboard users.

---

### WeeklyReviewModal.tsx

- **Path:** `src/ui/components/WeeklyReviewModal.tsx` (362 lines)
- **Purpose:** Weekly productivity review modal with charts and analytics. Displays completion rate, task flow, daily stats, busiest day, productive time, neglected projects, overdue tasks, streaks, accomplishments, and suggestions.
- **Key Exports:** `WeeklyReviewModal`, `WeeklyReviewData`
- **Props:**
  - `open: boolean`
  - `onClose: () => void`
  - `data: WeeklyReviewData` -- pre-computed review data (from `weekly_review` AI tool)
- **Key Dependencies:** `lucide-react` (X, CheckCircle2, PlusCircle, AlertTriangle, Flame, Trophy, FolderX, Lightbulb), `useFocusTrap` hook
- **Used By:** `AIChatPanel.tsx` (opened when AI generates a weekly review)
- **Notes:** Renders as a portal modal with focus trap. Sections include: completion rate percentage, task flow (created/completed/cancelled/net), daily stats bar chart, busiest day highlight, productive time of day, neglected projects list, overdue tasks, current/best streaks, top accomplishments, and actionable suggestions. Uses `WeeklyReviewData` interface for typed data input.

---

### ExtractTasksModal.tsx

- **Path:** `src/ui/components/ExtractTasksModal.tsx` (397 lines)
- **Purpose:** Paste unstructured text (meeting notes, emails), and the AI extracts actionable tasks for review and batch creation.
- **Key Exports:** `ExtractTasksModal`
- **Props:**
  - `open: boolean`
  - `onClose: () => void`
  - `projects: Project[]` -- for project assignment dropdown
  - `onCreateTasks: (tasks, projectId) => Promise<void>` -- batch create callback
- **Key Dependencies:** `lucide-react` (FileText, Loader2, Check, AlertCircle), `useFocusTrap` hook
- **Used By:** `AIChatPanel.tsx`, command palette
- **Notes:** Three-step flow: (1) paste text, (2) AI extracts tasks with priority/due date/description, (3) user reviews, selects/deselects individual tasks, assigns a project, and confirms creation. Each extracted task shows priority badge (P1-P4 with color), due date, and description. Supports select-all/deselect-all toggle.

---

## Animation Components

### AnimatedPresence.tsx

- **Path:** `src/ui/components/AnimatedPresence.tsx` (31 lines)
- **Purpose:** Drop-in replacement for Framer Motion's `AnimatePresence` that respects reduced motion preferences (OS-level and app setting).
- **Key Exports:** `AnimatedPresence`, `useReducedMotion` (re-exported)
- **Props:** Same as `AnimatePresenceProps` from `framer-motion`
- **Key Dependencies:** `framer-motion` (AnimatePresence), `useReducedMotion` from `./useReducedMotion.js`
- **Used By:** Task list transitions, sidebar animations, modal enter/exit
- **Notes:** When reduced motion is preferred, Framer Motion internally skips animations but `AnimatePresence` still tracks presence for conditional rendering. The `useReducedMotion` hook checks both the OS `prefers-reduced-motion` media query and the app's `reduce_animations` setting.

---

### CompletionBurst.tsx

- **Path:** `src/ui/components/CompletionBurst.tsx` (44 lines)
- **Purpose:** CSS keyframe particle burst effect triggered on task completion. Renders 8 small colored dots that burst outward from the center.
- **Key Exports:** `CompletionBurst`
- **Props:**
  - `active: boolean` -- whether the burst animation should play
- **Key Dependencies:** `useReducedMotion` from `./useReducedMotion.js`
- **Used By:** `TaskItem.tsx` (on completion toggle)
- **Notes:** Returns `null` when `active` is false or reduced motion is preferred. Uses CSS custom properties `--burst-angle` and `--burst-color` for each particle. Colors cycle through success (green), accent (indigo), and warning (amber) using CSS variables. Animation defined in `index.css` via `completion-burst-particle` class.

## 9+ remediation notes

- `BottomNavBar` uses a real click handler for the center AI button, so keyboard activation opens AI chat while pointer long-press still opens voice.
- `QuickAddModal` is a labeled modal dialog with `role="dialog"`, `aria-modal="true"`, focus trapping, Escape dismissal, backdrop dismissal, and focus restoration through `useFocusTrap`.
