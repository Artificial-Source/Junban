# Release candidate parity inventory

The contract below compares archived Junban `5e2b2b5adc865f401843c5030285293c5fabccc5` with rewrite baseline `bcedecb4608ce069c27a2069bbe8755eb4b1b140`. Its 96 numbered rows cover each ExecPlan inventory bullet once; ten additional rows cover related legacy workflows. Historical gap statements describe that baseline, **not** the current state of the product. A named test or an expected result below is not evidence that it passed.

**R1 blocked on installed extension focus, candidate [`e0223ed258`](rc-screens/e0223ed258/README.md).** Installing Pomodoro by keyboard succeeded, but the next permission action could not be reached without leaving the dialog. The installed grip and card drags, keyboard Move, Quick Capture and private-session teardown passed. All 234 hosted screen/theme combinations passed; the prior Diagnostics resize/Cancel failure did not recur.

The [matched 106-row ledger](rc-screens/e0223ed258/inventory.csv) records each legacy reference, current surface, steps, expected and observed behavior, evidence SHA and disposition. [Named cases](rc-screens/e0223ed258/cases.csv), [hosted keyboard](rc-screens/e0223ed258/hosted-keyboard.csv), [installed keyboard](rc-screens/e0223ed258/installed-keyboard.csv) and [package receipts](rc-screens/e0223ed258/receipts.json) distinguish live UI, component, owner and fixture observations. Physical rows remain **pending owner session**. R2–R6 entries are dependencies, not release clearance.

**Historical, not current candidate evidence:** [e310cfaa14 hosted rerun](rc-screens/e310cfaa14/README.md); [f3c2b643 inventory](rc-screens/inventory-results.md), [hosted](rc-screens/hosted.md) and [installed](rc-screens/installed.md).

[Verified product gaps and decisions](rc-parity-gaps.md) correct the partial-coverage descriptions below. Each `G1`–`G8` is a repair group, not a severity or approval. `C` means baseline source/test coverage, `M` requires manual use, `G` means missing behavior, and `D` requires the referenced existing scope decision. There are 24 distinct product repair rows. Item 211 references 201; item 314 is release evidence, separate from app behavior. The source inventory also distinguishes narrower intentional exceptions within otherwise retained workflows.

On either side `V/`=`src/ui/views/`, `U/`=`src/ui/components/`, `S/`=`src/ui/views/settings/`, `TB/`=`src/plugins/builtin/timeblocking/`; candidate `R/`=`crates/junban-server/src/`, `DB/`=`crates/junban-storage/src/`, `E/`=`tests/e2e/`; `F`, `W`, `N` are respectively `E/functional.spec.ts`, `E/workspace-quality.spec.ts`, `E/desktop-renderer.functional.spec.ts`. `EP`=`goals/rust-rewrite/execplan.md`.

Use two disposable profiles, two authenticated clients, a project with two sections, two labels, parent/child tasks, overdue/today/future/unscheduled/completed/cancelled examples and a timed recurring task. Run hosted first, then installed; repeat the interactive rows with keyboard only, at desktop and phone widths, light/dark/Nord, forced colors, reduced motion and 200% zoom. Record SHA, platform, actual result and screenshot/receipt separately per row. Never photograph connection fragments, provider keys or private paths.

## Tasks and organization — EP 189–202

- 189 CRUD and status [V/Inbox.tsx, V/Cancelled.tsx] → Inbox, Details, Cancelled [V/Inbox.tsx, U/TaskDetailPanel.tsx, V/Cancelled.tsx]  
  **Existing check:** F # authenticated CRUD: create, edit, complete, uncomplete, delete; R/tests_api.rs # task_crud_status_and_list_filters  
  **Manual check:** Create, open, rename, complete, undo completion, cancel, restore, delete; reload ⇒ one task follows each status and is absent after deletion  
  **Baseline disposition:** C.
- 190 Fields [U/TaskMetadataSidebar.tsx] → Details [U/TaskDetailPanel.tsx]  
  **Existing check:** W # New York keeps deadline instant, clears both due fields, and uses server Today; U/MarkdownPreview.test.tsx # renders safe markdown  
  **Manual check:** Save title, Markdown, each P1–P4, due day/wall time, independent deadline and Someday; reopen, clear due ⇒ description renders safely, deadline unchanged, Someday membership correct  
  **Baseline disposition:** M.
- 191 Estimate/actual/dread/defaults [U/DreadLevelSelector.tsx, S/general/TaskDefaultsSection.tsx] → Details and Settings→Essentials [U/taskDraft.ts, S/EssentialsTab.tsx]  
  **Existing check:** U/TaskDetailPanel.test.tsx # saves all draft field changes in one PATCH when Save is pressed  
  **Manual check:** Set defaults, create task, save 45 estimated/30 actual and dread 5; reload ⇒ defaults applied only on creation; values survive  
  **Baseline disposition:** M.
- 192 Projects/sections [U/AddProjectModal.tsx, V/Project.tsx] → New Project, project list, `junban project edit/archive` [U/AddProjectModal.tsx, V/Project.tsx, docs/cli.md]  
  **Existing check:** DB/tests.rs # project_section_tag_template_and_filter_crud; none for missing controls  
  **Manual check:** Create colored child with emoji, custom hex and favorite; create/rename/order sections and archive project ⇒ hierarchy/icon/order persist, archived project leaves active navigation without deleting tasks. GUI offers name, swatches and list/board; CLI or storage CRUD is not equivalent GUI coverage  
  **Baseline disposition:** G3.
- 193 Labels [V/FiltersLabels.tsx] → Filters & Labels, Details, `junban tag edit` [V/FiltersLabels.tsx, U/TaskDetailPanel.tsx, docs/cli.md]  
  **Existing check:** W # the displayed filter example matches an overdue P1 with the work label  
  **Manual check:** Create and assign a label; open its management-row destination, then filter via `#work` ⇒ both show only tagged tasks. Candidate management row offers delete but no destination  
  **Baseline disposition:** G3.
- 194 Hierarchy [U/SubtaskSection.tsx, U/TaskList.tsx] → Details inline subtask/parent search and project task handle [U/TaskDetailPanel.tsx, U/TaskItem.tsx]  
  **Existing check:** U/TaskDetailPanel.test.tsx # creates a subtask with parent_id through create mutation (P2-FE-008); U/TaskList.hierarchy.test.tsx # wires indent/outdent keyboard actions on the drag handle; DB/tests.rs # db_p2_007_overlapping_bulk_delete_dedupes_closure_and_undoes  
  **Manual check:** Nest three levels, outdent, try a cycle, delete overlapping parent/child, Undo ⇒ no cycle, orphan, duplicate restore or unrelated deletion  
  **Baseline disposition:** C.
- 195 Relations/comments/activity [U/TaskDetailPanel.tsx] → Details→Relations/Comments/Activity [U/TaskDetailPanel.tsx]  
  **Existing check:** U/TaskDetailPanel.test.tsx # resolves relation titles and supports add/remove (P2-FE-008); # refreshes activity after adding a comment and when selecting the Activity tab  
  **Manual check:** Add/remove dependency, reject reverse cycle, add/edit/delete comment; inspect history ⇒ correct task IDs, ordered history and no phantom change  
  **Baseline disposition:** C.
- 196 Drag and explicit reorder [V/Board.tsx, U/TaskList.tsx] → board drag and project-list handle [V/Board.tsx, U/TaskItem.tsx]  
  **Existing check:** F # board move control is keyboard-operable across sections (P2-FE-008); U/TaskList.reorder.test.tsx # moves a middle task up and down via Alt+Arrow keys  
  **Manual check:** Move by pointer then keyboard across sections and within list, reload ⇒ precise position persists; hidden siblings retain order  
  **Baseline disposition:** C.
- 197 Bulk actions [U/BulkActionBar.tsx] → selection bar and `junban task bulk` [U/BulkActionBar.tsx, docs/cli.md]  
  **Existing check:** U/BulkActionBar.test.tsx # sends the selected catalog tag UUID, never free text; DB/tests.rs # db_p2_002_bulk_complete_cascades_pending_descendants_and_caps  
  **Manual check:** Ctrl/Shift-select three of four; complete, undo, move, tag, bulk update, delete with confirmation ⇒ only intended selection and documented descendants change  
  **Baseline disposition:** M.
- 198 Retry/undo/redo [src/ui/context/UndoContext.tsx] → receipt toast, command palette [src/ui/context/WorkspaceContext.tsx]  
  **Existing check:** E/product-shell.spec.ts # a lost reply stays with its draft across two tabs; same-change retry creates exactly one Undo  
  **Manual check:** Lose response after commit, retry same action, undo, redo, reload another tab ⇒ exactly one created task and one reversible change; editor text undo remains local  
  **Baseline disposition:** C.
- 199 Templates [S/TemplatesTab.tsx] → Settings→Templates, Quick Add [U/TemplatesSection.tsx, U/QuickAddModal.tsx]  
  **Existing check:** U/QuickAddModal.test.tsx # collects unique required variables before apply; U/TemplatesSection.test.tsx # does not expose recurrence controls **pins the gap**  
  **Manual check:** Save weekly template with `{{client}}` in title/description, priority and tags; apply twice with different values ⇒ both tasks retain independent recurrence. Candidate can apply variables but cannot author recurrence  
  **Baseline disposition:** G4.
- 200 Plain-language capture/query [docs/backend/PARSER.md, docs/backend/CORE.md] → inline/Quick Add and filter field [U/TaskInput.tsx, crates/junban-domain/src/{quick_entry,query}.rs]  
  **Existing check:** crates/junban-domain/tests/parsers.rs # quick_entry_preview_spans_cover_every_consumed_word_in_utf16; none for timed capture  
  **Manual check:** Compare `Return books tomorrow p2` with legacy `buy milk tomorrow at 3pm p1 #groceries +shopping`, `standup daily`, `clean house every 2 weeks`, `deep work ~2h`; inspect chips and saved detail ⇒ title stripped only of recognized intent, correct local time/project/interval/duration or explicit correction before save. `QuickEntry` has no due-time field; `@project`, `~N`, `every:weekly` are not a timed-sentence substitute  
  **Baseline disposition:** G1.
- 201 Search/saved/advanced filtering [V/FiltersLabels.tsx, src/ui/saved-filters.ts] → `/search`, `/filters`, `/filters/saved/:id` [U/SearchModal.tsx, V/{FiltersLabels,FilterView}.tsx]  
  **Existing check:** W # search and explicit project board survive direct links, reload, and history; DB/tests.rs # query_and_combines_two_tags_with_status_list_and_project  
  **Manual check:** Search exact task; save multi-clause filter, change its name/query, delete, watch My Views in second tab ⇒ correct matches and no stale link. Candidate `SavedFilterRow` only opens; `useCatalogMutations.ts` already exposes patch/delete  
  **Baseline disposition:** G3.
- 202 Recurrence lifecycle [docs/backend/CORE.md §recurrence] → Details→Recurrence/preview [U/{RecurrencePicker,RecurrencePreview}.tsx]  
  **Existing check:** E/product-planning.spec.ts # the short-month successor keeps its anchor through edit, completion and Undo  
  **Manual check:** Complete Jan 31 monthly task twice through February, undo; repeat timed at DST and after modifying successor ⇒ original anchor retained, exact untouched successor reversed, changed successor protected  
  **Baseline disposition:** C.
- Legacy task menu [src/ui/app/TaskContextMenu.tsx:260–379] → task row/detail [U/{TaskItem,TaskDetailPanel}.tsx]  
  **Existing check:** none for menu/duplicate/copy  
  **Manual check:** Right-click or invoke keyboard menu; set date/priority/reminder/label, move to Inbox/project/Someday, go to project, duplicate and copy link ⇒ one independent copy and link opens original. Details covers many edits, not this menu or duplicate/copy workflow  
  **Baseline disposition:** G4.

## Views and interaction — EP 206–220

- 206 Six built-ins [docs/frontend/VIEWS.md] → `/inbox`, `/today`, `/upcoming`, `/someday`, `/completed`, `/cancelled` [V/{Inbox,Today,Upcoming,Someday,Completed,Cancelled}.tsx]  
  **Existing check:** R/tests_api.rs # p2_api_003_view_presets_use_exact_server_date_semantics_and_filters; W # Matrix offers Retry after a failed read, and cancelled tasks are not completed  
  **Manual check:** Use dated/status fixture, project filter in history, expand overdue and reschedule, restore cancelled ⇒ Today includes overdue, Upcoming groups future and overdue separately, terminal histories distinguish statuses  
  **Baseline disposition:** M.
- 207 Project list/Kanban/calendar [V/{Project,Board}.tsx, README.md board screenshot] → `/projects/:id`, `/projects/:id/board`, `/projects/:id/calendar` [V/{Project,Board,Calendar}.tsx]  
  **Existing check:** W # search and explicit project board survive direct links, reload, and history; E/product-planning.spec.ts # Board peeks at the next column, stays scrolled after a live edit and can move to the empty lane  
  **Manual check:** Open explicit layout against opposite preference; move card to empty/unsectioned lane, refresh ⇒ correct project, lane and history  
  **Baseline disposition:** C.
- 208 Calendar [V/Calendar.tsx, screenshots/calendar-dark.png] → Calendar [V/Calendar.tsx, V/calendar/]  
  **Existing check:** F # calendar Day/Week/Month modes and project-filter reuse  
  **Manual check:** Switch Day/Week/Month, previous/next/today, project filter, month end, open/complete card ⇒ correct civil dates, no other project's tasks  
  **Baseline disposition:** C.
- 209 Matrix [V/Matrix.tsx, screenshots/matrix-dark.png] → `/matrix` [V/Matrix.tsx]  
  **Existing check:** F # matrix pointer/keyboard equivalent move and awaited failure  
  **Manual check:** Move pending task across four quadrants by pointer and keyboard; reject one move ⇒ correct priority/urgency persists; failure is announced without moving task  
  **Baseline disposition:** C.
- 210 Task page/modal [U/TaskDetailPanel.tsx, V/TaskPage.tsx] → Details and `/tasks/:id` [U/TaskDetailPanel.tsx:884–894, V/TaskPage.tsx]  
  **Existing check:** W # two tabs merge untouched task fields and the direct task page remains nonmodal; none for working previous/next  
  **Manual check:** Open middle of three tasks, use Previous/Next, open full page, Back, Escape ⇒ adjacent visible task without reopening list and return focus to opener. Candidate labels both arrows unavailable  
  **Baseline disposition:** G4.
- 211 Filters & Labels/saved filter views [V/FiltersLabels.tsx] → Filters & Labels and `/filters/saved/:id` [V/FilterView.tsx]  
  **Existing check:** E/rc-organization.spec.ts # saved filter edits and deletion follow its open deep link in another tab; V/FilterView.test.tsx # distinguishes loading and recoverable catalog failure from a confirmed missing filter  
  **Manual check:** Open an existing saved filter, interrupt its catalog read, restore connectivity and Retry. Then delete from a second tab and reload ⇒ a read failure offers Retry without suggesting deletion; successful refresh first shows the matching tasks, then confirms absence after actual deletion.  
  **Baseline disposition:** G3 for the management workflow shared with 201; M for the independent read-failure check.
- 212 Productivity [V/Stats.tsx, screenshots/stats-dark.png] → `/stats` [V/Stats.tsx]  
  **Existing check:** V/Stats.test.tsx # renders Rust-derived aggregates for the normal runtime route  
  **Manual check:** Record known completions/actual minutes on two days, select period ⇒ trend, count, time and streaks agree with seeded dates  
  **Baseline disposition:** M.
- 213 Navigation [U/{Sidebar,MobileDrawer,BottomNavBar}.tsx] → rail, More, touch drawer and bottom Add [U/{Sidebar,MobileDrawer,BottomNavBar}.tsx]  
  **Existing check:** E/product-shell.spec.ts # all five targets respond to touch while a toast is present; More opens the enabled reviews  
  **Manual check:** Collapse/expand rail, open drawer, each destination, Escape; tap all five during toast ⇒ named targets stay reachable, focus restored. Center AI/long-press and duplicate FAB replaced by Add: D, EP:865 → `evidence/wave-4-context-map.md` §A; chat/voice remain elsewhere  
  **Baseline disposition:** C.
- Legacy favorites and project progress [U/Sidebar.tsx, docs/frontend/COMPONENTS.md §Sidebar] → project tree [U/Sidebar.tsx:274–351]  
  **Existing check:** none for production favorites/progress  
  **Manual check:** Favorite a view/project and complete one of two project tasks ⇒ shortcuts and live fraction/count persist; candidate progress is a QA-only name lookup  
  **Baseline disposition:** G3.
- 214 Quick Add/search/palette/custom shortcuts [docs/frontend/SHORTCUTS.md] → overlays and Settings→Keyboard [U/{QuickAddModal,SearchModal,CommandPalette}.tsx, S/KeyboardTab.tsx]  
  **Existing check:** S/settingsParity.test.tsx # records keyboard conflicts without saving and accepts a free rebind; # records a two-key chord after a pending first key  
  **Manual check:** Record conflicting then free chord, reload, invoke palette/search/create; type in editor ⇒ conflict explained, binding persisted, text unaffected  
  **Baseline disposition:** C.
- Legacy list j/k, Enter, Escape and theme shortcut [docs/frontend/SHORTCUTS.md] → bindings [S/keyboardShortcuts.ts, U/TaskItem.tsx]  
  **Existing check:** none for legacy next/previous or toggle-theme action  
  **Manual check:** Without mouse traverse list, open middle task, return, toggle theme from workspace ⇒ focus remains on selected row and theme changes; current defaults list neither next/previous nor toggle theme  
  **Baseline disposition:** G4 for missing keyboard workflow; binding spelling need not match.
- 215 Responsive [docs/guides/ACCESSIBILITY.md] → workspace, narrow drawers and settings [src/ui/app/AppLayout.tsx, S/SettingsDialog.tsx]  
  **Existing check:** E/product-visual.spec.ts # the inline correction fits at a 200%-equivalent CSS viewport in Nord  
  **Manual check:** At 320×240, 390×844, 1440×900 and 200%, open each dialog/board/calendar lane ⇒ final control reachable, no document overflow or hidden save  
  **Baseline disposition:** M.
- 216 Appearance [docs/frontend/THEMES.md] → Settings→Appearance [S/AppearanceTab.tsx, src/ui/themes/manager.ts]  
  **Existing check:** F # confirmed density changes task-row spacing (P4-UI-R1)  
  **Manual check:** Switch System/light/dark/Nord, accent, density, font; reopen app ⇒ actual rows/text change and settings persist  
  **Baseline disposition:** M.
- 217 A11y [docs/guides/ACCESSIBILITY.md] → global shell/dialogs [src/index.css, src/ui/app/AppLayout.tsx]  
  **Existing check:** E/axe.spec.ts # keyboard: task dialog traps focus, escapes, and restores its opener; W # warning and error text have 4.5:1 contrast on actual light, dark and Nord surfaces  
  **Manual check:** Use skip link, screen reader and keyboard through nested modal; force colors/reduce motion ⇒ visible focused control, correct names/landmarks/live results, only uppermost modal receives Escape  
  **Baseline disposition:** M.
- 218 Large lists/loading/mutation feedback [U/TaskList.tsx, docs/frontend/COMPONENTS.md] → bounded paging, skeleton, toast, live banner [U/{TaskList,Skeleton,Toast,LiveUpdatesBanner}.tsx]  
  **Existing check:** W # project paging preserves concurrently moved hidden siblings and reaches later pages; E/product-shell.spec.ts # a denied write is not a sign-out, and an interruption before commit preserves the draft  
  **Manual check:** Scroll through >100 tasks, interrupt refresh/mutation, retry ⇒ later rows reachable, last known data/draft preserved, no false success. Paging need not copy legacy virtualization  
  **Baseline disposition:** C.
- 219 Onboarding [U/OnboardingModal.tsx, U/onboarding/{StepTheme,StepPreset,StepAI}.tsx] → pristine Today example, Appearance and AI card [U/GettingStarted.tsx, src/ui/ai/{AiOnboarding,StepAI}.tsx]  
  **Existing check:** E/product-visual.spec.ts # a pristine Today teaches inline entry without opening a modal; none for production presets  
  **Manual check:** Fresh profile: choose theme/accent and Minimal/Standard/Power, skip AI or enter settings, relaunch ⇒ chosen feature set persists. EP:865 approves capture hint, not abandonment of presets; `StepAI` visual fixture is not a production wizard  
  **Baseline disposition:** G5.
- 220 Sound/completion animation [U/TaskItem.tsx, U/CompletionBurst.tsx] → Settings→Features, list and Quick Wins [S/FeaturesTab.tsx, U/TaskItem.tsx, V/DopamineMenu.tsx]  
  **Existing check:** src/ui/lib/soundPolicy.test.ts # gates task events on their individual flags  
  **Manual check:** Preview volume and create/delete/complete/reminder sounds; complete list task and Quick Win with motion on/off ⇒ celebrate only committed completion and suppress motion on request. Quick Wins has confetti; ordinary task-row burst absent  
  **Baseline disposition:** G4 for row burst, M for physical sound.

## Planning, motivation and time — EP 224–233

- 224 Reminder/snooze/recurrence [docs/guides/NOTIFICATIONS.md] → Details→Reminder, Features→channels [U/ReminderSnooze.tsx, src/ui/hooks/useReminderDelivery.ts]  
  **Existing check:** E/product-planning.spec.ts # tomorrow snoozes to 09:00 across spring DST without changing the due date; DB/tests.rs # reminder_recurring_complete_creates_child_occurrence_and_undo_restores  
  **Manual check:** Set recurring timed reminder, use two tabs, snooze, complete and Undo; disable channels, deny browser permission, resume ⇒ due date unchanged, no duplicate accepted channels, terminal delivery or honest suppression, toast opens exact task  
  **Baseline disposition:** M.
- 225 Plan My Day/End of Day [U/{DailyPlanningModal,DailyReviewModal}.tsx] → Today/More dialogs [same paths]  
  **Existing check:** F # Plan/EOD/Weekly dialogs focus, escape, and primary actions; U/DailyPlanningModal.test.tsx # enforces max 3 focus selection and session Set Aside exclusions  
  **Manual check:** Select three focus tasks, set one aside, carry unfinished work forward ⇒ right civil day, selection limit, no advance on failed write  
  **Baseline disposition:** C.
- 226 Weekly review/capacity [U/WeeklyReviewModal.tsx, V/Today.tsx] → Today→Weekly Review, Essentials→capacity [U/WeeklyReviewModal.tsx, S/EssentialsTab.tsx]  
  **Existing check:** U/WeeklyReviewModal.test.tsx # renders the Rust default Sunday week range and aggregate facts  
  **Manual check:** Set 120-minute capacity, plan 150, change week start and review prior completed week ⇒ overload and created/completed/cancelled figures match fixture  
  **Baseline disposition:** M.
- 227 Focus [U/FocusMode.tsx] → palette, Details, `?focus=1` [U/FocusMode.tsx]  
  **Existing check:** F # Focus Mode all-pending navigation and exit  
  **Manual check:** Start on named task, next/previous, skip, complete, Escape; focus text input during shortcut ⇒ correct task and no accidental completion  
  **Baseline disposition:** C.
- 228 Frog/Quick Wins/Task Jar [U/{EatTheFrog,TaskJar}.tsx, V/DopamineMenu.tsx] → `/dopamine-menu` [V/DopamineMenu.tsx:102–124,261–288]  
  **Existing check:** V/DopamineMenu.test.tsx # renders server-ordered quick wins and deterministic frog/jar cards  
  **Manual check:** Enable all; seed two due tasks and high-dread task; open/complete frog, pick then redraw Jar ⇒ another eligible task when possible, reduced-motion honored. Current card opens first deterministic pick only; no redraw/dismiss or Today picker  
  **Baseline disposition:** G6.
- 229 Smart Nudges [src/ui/hooks/useNudges.ts] → Features→five rules; live toast [src/ui/hooks/useSmartNudges.ts, S/FeaturesTab.tsx]  
  **Existing check:** F # Smart Nudge session dismissal; crates/junban-domain/tests/temporal.rs # planning_capacity_and_nudge_bounds  
  **Manual check:** Independently trigger overdue, approaching deadline, stale, empty Today and overcapacity; leave idle across threshold with no write, dismiss, reopen new session ⇒ deferred initial check, periodic reevaluation, dismissal only for session. Candidate key is day/revision; its 8 s timer dismisses, not refreshes  
  **Baseline disposition:** G6.
- 230 Day/week, 1–7 columns, drag/create/move/resize [TB/components/TimeblockingView.tsx] → Timeblocking [V/Timeblocking.tsx:707–752, V/timeblocking/TimelineGrid.tsx]  
  **Existing check:** F # timeblocking Day/Week CRUD move resize replan and slot membership without civil drift; none for 3D/5D  
  **Manual check:** Choose Day, 3D, 5D, Week and each supported column count; drag-create/move/resize across date boundary ⇒ actual headings and pressed button match selected span, changes persist. Current handler maps every non-Day option to Week  
  **Baseline disposition:** G2.
- 231 Blocks/slots/work hours/grid/duration [TB/components/SettingsPopover.tsx] → Timeblocking gear, slot editor, Essentials [V/timeblocking/{SettingsPopover,BlockEditorDialog}.tsx, V/Timeblocking.tsx:105–117]  
  **Existing check:** V/Timeblocking.test.tsx # uses confirmed planning work hours for the timeline bounds; # reorders slot membership through keyboard-equivalent controls; none for changing grid/duration  
  **Manual check:** Set non-hour-aligned work start, change grid and duration, add unsized block and re-open gear ⇒ rendered work bounds preserve minutes; new block length/snap follow persisted choices. Candidate prints fixed 15/30 and formats only the hour in popover  
  **Baseline disposition:** G2.
- 232 Series/replan/current focus [TB/components/FocusTimer.tsx, TB/hooks/useTimeblockingBlocks.ts] → series editor/replan [V/timeblocking/{BlockEditorDialog,ReplanBanner}.tsx]  
  **Existing check:** V/Timeblocking.test.tsx # labels series editing and mutates the owner id for virtual occurrences; # surfaces locked replan semantics and awaits replan failures  
  **Manual check:** Edit recurring occurrence, replan unfinished past block leaving locked one, start focus inside a current block ⇒ one series updated, locked work untouched, countdown/status/stop available. Ordinary Focus Mode is not a block countdown  
  **Baseline disposition:** G2.
- 233 AI-assisted scheduling [TB/ai-tools.ts] → AI chat `auto_schedule_day` / `apply_auto_schedule_day` [R/ai_tool_executor.rs, docs/ai-and-voice.md]  
  **Existing check:** R/ai_tool_executor.rs # extract_preview_is_read_and_schedule_previews_do_not_mutate; src/ui/ai/chat/ToolProposalCard.test.tsx # shows every approved block including the final task id beyond generic 2k JSON  
  **Manual check:** Ask AI to schedule, reject, then approve fresh proposal ⇒ no write before approval, exact blocks after  
  **Baseline disposition:** C.
- Legacy **offline** auto-schedule [TB/hooks/useAutoSchedule.ts] → Timeblocking toolbar [V/Timeblocking.tsx:750–774]  
  **Existing check:** V/Timeblocking.test.tsx # labels manual block creation truthfully outside the visual-fixture route **pins difference**  
  **Manual check:** Disable AI, add unscheduled tasks and occupied time, request proposal, cancel then apply ⇒ free slots proposed without provider and written only on Apply. Candidate opens single Add Block dialog; QA-only label is not coverage  
  **Baseline disposition:** G2.
- Legacy block shortcuts [TB/hooks/useTimeblockingContextMenu.ts] → selected block/slot editor [V/timeblocking/BlockEditorDialog.tsx]  
  **Existing check:** V/Timeblocking.test.tsx # creates, edits, moves, resizes, and deletes blocks with awaited mutations; none for clipboard  
  **Manual check:** Link/unlink task, lock, recolor, duplicate/copy block, paste on another day, clear slot ⇒ independent copy and original untouched. Editor covers link/lock/color; clipboard/duplicate workflow missing  
  **Baseline disposition:** G2.

## Data, settings, recovery — EP 239–247

- 239 SQLite/migrations [docs/backend/{DATABASE,STORAGE}.md] → one private profile, startup/recovery [DB/migration.rs, docs/setup.md]  
  **Existing check:** DB/migration.rs # schema_v1_worker_reopens_replays_backs_up_and_restores; # future_schema_version_is_rejected_without_mutation  
  **Manual check:** Open previous **rewrite** fixture, relaunch, inspect IDs; try future version on separate copy ⇒ one migration, verified private pre-migration copy, newer data unchanged on refusal  
  **Baseline disposition:** C. Live Markdown/sql.js and old database/receipt format D, EP:43–46,72–75.
- 240 Complete backup [docs/backend/COMPLETE_BACKUP.md] → Settings→Data: Create/Check/Restore, CLI `data backup/restore` [S/DataTab.tsx, R/tests_api/recovery.rs]  
  **Existing check:** E/product-backup.spec.ts # checks a real download on mobile without changing live tasks or requiring a restart; # cancels without uploading, then restores into a different disposable profile only after consent  
  **Manual check:** Backup A with hierarchy, tags, chats, plugin settings; check good/truncated files; cancel then restore into B over sentinel; restart ⇒ check never writes, failure preserves sentinel, success replaces B only; secrets excluded, plugins inactive pending verification  
  **Baseline disposition:** C. Old envelope D, EP:72.
- 241 JSON/CSV/Markdown export [S/DataTab.tsx] → Settings→Data, `junban data export` [S/DataTab.tsx, DB/transfer_ops.rs]  
  **Existing check:** DB/transfer_ops.rs # transfer_paged_native_exports_reimport_lossless_text_and_tags  
  **Manual check:** Export each with Unicode, multiline description, comma-bearing tag; inspect and reimport ⇒ documented fields survive, no backup or secret material claimed  
  **Baseline disposition:** C.
- 242 Markdown/plain text/JSON/Todoist imports [S/DataTab.tsx, docs/backend/CORE.md] → Data import, CLI `data import-preview/import` [S/DataTab.tsx, crates/junban-domain/src/transfer.rs]  
  **Existing check:** crates/junban-domain/src/transfer.rs # todoist_maps_priority_and_reports_unknown_fields; DB/transfer_ops.rs # import_keeps_input_order_without_reusing_existing_sibling_ranks  
  **Manual check:** Try each documented format plus native CSV; map Todoist P4→Junban P1, project and tag; inspect multiline Markdown and warnings ⇒ matching task count/fields, unsupported fields announced  
  **Baseline disposition:** M.
- 243 Preview/validation [S/DataTab.tsx] → Preview→Apply [S/DataTab.tsx, docs/cli.md]  
  **Existing check:** R/tests_api.rs # import_fingerprint_conflict_reports_only_the_known_remedy; DB/transfer_ops.rs # import_late_catalog_validation_failure_is_atomic  
  **Manual check:** Preview, change bytes, submit old fingerprint; then preview and apply correct bytes ⇒ unchanged data on refusal, exactly reviewed rows on success  
  **Baseline disposition:** C.
- 244 Settings [S/{FeaturesTab,AppearanceTab}.tsx, S/general/] → Essentials/Appearance/Features/Keyboard [S/{EssentialsTab,AppearanceTab,FeaturesTab,KeyboardTab}.tsx]  
  **Existing check:** S/settingsParity.test.tsx # uses ConfirmDialog when confirm_before_delete is true; F # confirmed density changes task-row spacing (P4-UI-R1)  
  **Manual check:** Change startup view, week start/timezone/12–24 h/date, task defaults, sounds, nudges, capacity; reload another tab ⇒ visible behavior follows values. Legacy individually hid sections/board/deadlines/duration/comments/chords/filters and offered Enable All/reset; candidate Features offers different six switches  
  **Baseline disposition:** G5 for these switches; M for remaining preferences.
- 245 Redacted errors [S/{ErrorLogPanel,AboutTab}.tsx] → Diagnostics [S/DiagnosticsTab.tsx, R/diagnostics.rs]  
  **Existing check:** R/diagnostics.rs # redacts_token_authorization_bearer_userinfo_and_query; R/tests_api.rs # diagnostics_ring_records_auth_failures_and_supports_clear  
  **Manual check:** Trigger harmless failed request using synthetic markers, filter/refresh/clear; seek Copy report with frontend error and runtime/version ⇒ no URL secrets, usable support report. Current screen exposes server ring and Clear, not combined copy report/system counts/credits  
  **Baseline disposition:** G8.
- 246 Hosted administration [README.md §Optional hosted access, S/HostedWebAccessSection.tsx] → Settings→Hosted, `junban server hosts get/set`, `server rotate-token` [S/HostedTab.tsx, src/ui/desktop/DesktopHosted.tsx]  
  **Existing check:** W # hosted settings keep CLI pins read-only and retain a rejected custom draft; R/tests_api.rs # exact_raw_host_is_required_and_forwarded_host_is_ignored  
  **Manual check:** Add exact host, reject wildcard/port, disable/re-enable retained host, copy Serve command, cancel then rotate on disposable profile ⇒ loopback retained, startup pins immutable, old credentials stop working; Junban never executes Tailscale  
  **Baseline disposition:** C.
- 247 Multi-client/stale edit [docs/frontend/API_LAYER.md] → all workspace surfaces [src/ui/context/WorkspaceContext.tsx, U/TaskDetailPanel.tsx]  
  **Existing check:** F # cross-tab SSE convergence covers create, update, completion reversal, and delete; U/TaskDetailPanel.test.tsx # blocks a same-field remote conflict until the user chooses the latest value  
  **Manual check:** Two clients edit same/different fields, disconnect/reconnect with dirty draft ⇒ unrelated fields merge, conflict requires choice, no lost task/duplicate receipt  
  **Baseline disposition:** C.
- Legacy welcome→backup recovery and failed startup [U/OnboardingModal.tsx, docs/guides/TROUBLESHOOTING.md] → normal Data restore, native boot recovery, CLI recovery status [S/DataTab.tsx, src-tauri/boot/, docs/setup.md]  
  **Existing check:** R/tests_api/recovery.rs # restore_failures_after_quiescence_never_reopen_normal_admission  
  **Manual check:** Fresh profile restore before first capture; separately open failed-start fixture ⇒ explicit supported recovery without writing through normal UI or requiring onboarding completion; old sql.js cutover intentionally not reproduced, EP:72  
  **Baseline disposition:** M.

## CLI, MCP and agent integration — EP 251–257

- 251 Commands [docs/backend/CLI.md] → `junban task`, `project`, `tag`, `reminder`, `plan` [docs/cli.md]  
  **Existing check:** crates/junban-cli/tests/cli_wave2.rs # task_project_tag_export_backup_round_trip_on_temporary_owner; crates/junban-mcp/tests/mcp_stdio.rs # modern_discovery_and_first_reminder_preserve_due_date  
  **Manual check:** Add project/tag/task, set first reminder, snooze/dismiss, list daily/EOD/weekly/calendar/stats/nudges; compare GUI ⇒ same IDs, civil day, due date and revision  
  **Baseline disposition:** M.
- 252 Human/JSON [docs/backend/CLI.md] → `junban [--json] task list/status` [docs/cli.md]  
  **Existing check:** crates/junban-cli/tests/cli_human_output.rs # ergonomic_human_output_is_concise_and_json_unchanged; crates/junban-cli/tests/cli_status.rs # json_error_is_one_json_value_with_nonzero_exit  
  **Manual check:** Pipe success/error/help/version separately through JSON reader; compare human output ⇒ one value, proper exit codes, readable bounded rows, no progress on stdout  
  **Baseline disposition:** C.
- 253 Catalog [docs/backend/{CLI,MCP}.md] → `junban tools list`, `tool call`, MCP `tools/list` [docs/{cli,mcp}.md]  
  **Existing check:** crates/junban-cli/tests/cli_wave2.rs # tools_list_json_is_versioned_and_deterministic  
  **Manual check:** Discover with same scopes; use displayed schema/example with real UUID ⇒ equivalent authorized inventory; operator tools never leak to MCP  
  **Baseline disposition:** C.
- 254 Persistent tools/resources/prompts [docs/backend/MCP.md] → native `junban-mcp` stdio [docs/mcp.md]  
  **Existing check:** crates/junban-mcp/tests/mcp_stdio.rs # initialize_capabilities_tools_resources_prompts_and_eof_cleanup  
  **Manual check:** Official client initialize/list/call; read `junban://today`, paged task/project details, use `plan-my-day`, `triage-inbox`, `weekly-review`; EOF and reconnect ⇒ correct data, prompts read only, no orphan owner. Daily review/overdue/stats workflows also reachable via catalog, not necessarily old URI/prompt  
  **Baseline disposition:** C. MCP HTTP D: EP:254,458–480 and `evidence/phase-5-context-map.md:53`; owner HTTP is not MCP HTTP.
- 255 IDs/date/bounds [docs/backend/CLI.md, docs/backend/MCP.md] → `task get`, `list_tasks`, reminder tools [docs/{cli,mcp}.md]  
  **Existing check:** crates/junban-cli/tests/cli_wave2.rs # malformed_input_and_dates_fail_closed; crates/junban-mcp/tests/mcp_stdio.rs # blank_title_and_self_relation_report_validation_fields  
  **Manual check:** Use two identical titles; address exact UUID, invalid UUID/date, offset instant, unsupported confirmation ⇒ no fuzzy writes, field-specific bounded errors, due day unaffected  
  **Baseline disposition:** C.
- 256 One skill [`.agents/skills/junban/SKILL.md`, README.md] → same path plus docs/{cli,mcp}.md  
  **Existing check:** none for installing and following skill unaided  
  **Manual check:** Load skill from clone in fresh assistant; ask read-only for Today, then one-shot operator status and scoped MCP write in separate profile ⇒ chooses correct transport, discovers ID, does not request raw token  
  **Baseline disposition:** M.
- 257 Scoped credentials/no diagnostic stdout [docs/backend/MCP.md, docs/guides/SECURITY.md] → `auth create/list/revoke`, explicit server+private credential file [docs/cli.md]  
  **Existing check:** crates/junban-cli/tests/cli_auth.rs # auth_create_list_revoke_round_trip_keeps_token_off_stdout; crates/junban-mcp/tests/mcp_stdio.rs # revocation_fail_closes_live_session  
  **Manual check:** Create read-only credential, attempt write, revoke while MCP connected, list again ⇒ fail closed without profile elevation or extra stdout; record only metadata  
  **Baseline disposition:** C.
- Legacy registration of plugin-provided assistant tools [docs/backend/MCP.md, docs/plugins/API.md §§AI provider/tool] → Extensions commands versus fixed catalog [docs/plugins.md]  
  **Existing check:** crates/junban-cli/tests/cli_wave2.rs # tools_list_json_is_versioned_and_deterministic  
  **Manual check:** Enable plugin command; compare palette and agent discovery ⇒ only palette expands  
  **Baseline disposition:** D: EP Phase 7 accepted scope, `evidence/phase-7-context-map.md:38,112`; do not add operator grants to MCP to simulate parity.

## AI and voice — EP 263–275

- 263 Optional streamed chat [docs/backend/AI.md] → `/ai-chat` [src/ui/ai/AIChatRoute.tsx, R/ai_chat.rs]  
  **Existing check:** src/ui/ai/transport.test.ts # streams createAiResponse with fetch SSE, retained operation id, and no auto-retry; E/lazy-network-phase-6.spec.ts # ordinary / initial load fetches no AI/voice/local-model chunks or model origins  
  **Manual check:** Start disabled, enable consenting loopback provider, stream and Stop ⇒ incremental text, terminal state, no background provider access when off  
  **Baseline disposition:** C.
- 264 Sessions/memories/instructions/briefing [docs/backend/AI.md, S/ai/] → history/settings [src/ui/ai/AIChatPanel.tsx, S/ai/{AiTab,MemoryEditor}.tsx]  
  **Existing check:** R/tests_api/ai_response_actions.rs # daily_briefing_is_assistant_only_and_replays_after_disable; src/ui/ai/transport.test.ts # creates memories and deletes credentials with exact routes  
  **Manual check:** New/rename/switch/delete chat, add/edit/forget memory, set instructions, trigger briefing twice same day; relaunch ⇒ surviving history and explicit memories persist, one briefing, no implicit mutation  
  **Baseline disposition:** M.
- 265 Injected task/project/schedule context [docs/backend/AI.md; EP approved `evidence/phase-6-context-map.md:162`] → focused-task link and bounded conversation context [R/ai_chat.rs:241–255, R/ai_context.rs:100–183]  
  **Existing check:** R/ai_context.rs # deterministic_history_truncation_keeps_current_and_newest_messages; none for automatic project/schedule injection  
  **Manual check:** Seed synthetic project/block, open chat from task; inspect **first** request at consenting loopback provider before tools ⇒ focused task plus promised bounded planning context, no secrets. Assembly accepts focused task, history, memories/instructions but no project/schedule snapshot; tool retrieval is distinct  
  **Baseline disposition:** G7.
- 266 Task/project/tag/reminder/planning/scheduling tools [docs/backend/AI.md] → chat proposal/result cards [R/{ai_tool_registry,ai_tool_executor}.rs, src/ui/ai/chat/ToolProposalCard.tsx]  
  **Existing check:** R/tests_api/optional_authority.rs # ai_replan_approval_rejects_stale_targets; # ai_replan_approval_applies_unchanged_review_once  
  **Manual check:** Request one read and mutation per family; reject then approve, alter target before approving old proposal ⇒ reads immediate, exact consent produces one change, stale decision refused  
  **Baseline disposition:** M.
- 267 Extraction/follow-up/priority/pattern/workload/organization/energy [U/ExtractTasksModal.tsx, docs/backend/AI.md] → chat extraction/analysis tools and suggestions [R/ai_tool_executor.rs:783–824, src/ui/ai/tool-meta.ts, src/ui/ai/AIChatPanel.tsx]  
  **Existing check:** R/ai_tool_executor.rs # extract_preview_is_read_and_schedule_previews_do_not_mutate; none for selection dialog  
  **Manual check:** Paste notes with two actions and a question; select one, edit fields/project, ask priority, workload, energy and follow-up ⇒ only selected task created with reviewed fields; analyses nonmutating. Current extractor returns titles/count, not legacy select-all/deselect/review-per-task flow  
  **Baseline disposition:** G7.
- 268 Discovery, timeout, retry/cancel/failure [S/AITab.tsx, docs/backend/AI.md] → Settings→AI, chat Stop/retry [S/ai/AiTab.tsx, crates/junban-ai/tests/provider_contract.rs]  
  **Existing check:** S/ai/AiTab.test.tsx # discovers models only after explicit user action; crates/junban-ai/tests/provider_contract.rs # no_retry_after_body_acceptance_and_retry_after_is_capped  
  **Manual check:** Discover, simulate timeout before/after first response, cancel, retry safe failure ⇒ bounded explanation, no duplicate accepted run. Select unloaded LM Studio model ⇒ legacy `AITab.tsx:125–149` requested load; current offers discovery/manual ID, not equivalent load action  
  **Baseline disposition:** G7 for load; M for live providers.
- 269 Named presets [docs/backend/AI.md] → Settings→AI provider menu [S/ai/AiTab.tsx, docs/ai-and-voice.md]  
  **Existing check:** crates/junban-ai/tests/provider_authority.rs # every_domain_preset_has_exactly_one_runtime_descriptor; crates/junban-ai/tests/provider_runtime.rs # fragmented_sse_all_four_families  
  **Manual check:** Enumerate OpenAI, Anthropic, OpenRouter, Ollama, LM Studio, DeepSeek, Gemini, Mistral, Kimi, DashScope, Groq, ZAI; select model and send consented test prompt per permitted endpoint ⇒ correct origin/auth/wire family or explicit unavailable; local presets loopback only  
  **Baseline disposition:** M, not evidence of live vendor success.
- 270 Custom endpoint/auth [S/AITab.tsx] → Settings→AI→Custom/credential [S/ai/{AiTab,CredentialControl}.tsx]  
  **Existing check:** R/tests_api/ai_authority.rs # stale_credential_destination_preserves_binding  
  **Manual check:** Confirm custom destination, bind test credential, change destination before bind, try non-loopback HTTP ⇒ stale binding rejected, existing binding retained. Legacy pasted “OAuth Token”/consumer subscription login D: EP:270,277 and approved `evidence/phase-6-context-map.md:30–31,144`; not a broken browser OAuth redirect  
  **Baseline disposition:** C.
- 271 STT/TTS [docs/backend/VOICE.md] → Settings→Voice, chat mic/speak [S/voice/VoiceTab.tsx, src/ui/voice/cloud-speech.ts]  
  **Existing check:** src/ui/voice/cloud-speech.test.ts # posts multipart audio with exact field name and MIME, no retry; # posts strict {text} for TTS and validates no-store binary type/size  
  **Manual check:** Speak synthetic phrase then play answer, switch off “Speak responses” ⇒ transcript arrives once; independent playback toggle respected  
  **Baseline disposition:** M.
- 272 Speech adapters/models [docs/backend/VOICE.md] → Browser, OpenAI/Groq STT/TTS, Inworld TTS, local Whisper/Kokoro/Piper [docs/ai-and-voice.md, S/voice/LocalModelCard.tsx]  
  **Existing check:** E/acceptance-phase-6-local-voice.spec.ts # real Chromium hash-verified Whisper/Kokoro/Piper inference acceptance; R/tests_api/tests_voice_api.rs # cloud_speech_routes_authorize_parse_and_validate_before_egress  
  **Manual check:** Consent/download one pinned model, infer offline, remove/corrupt it; compare Browser/cloud destinations ⇒ no silent fallback or unapproved egress, Inworld not offered for STT. Replacement Piper voice D for old weights only, EP:890  
  **Baseline disposition:** M.
- 273 PTT/VAD/two-way call [U/VoiceCallOverlay.tsx, docs/backend/VOICE.md] → Chat mic/phone, Settings→Voice device/grace [src/ui/voice/{VoiceButton,VoiceCallOverlay,useVoiceController}.tsx; controller `.ts`]  
  **Existing check:** src/ui/voice/VoiceCallOverlay.test.tsx # renders listening/thinking/speaking/grace/error states; E/functional-phase-6-voice.spec.ts # phase-6 PTT permission denied shows guidance without logging secrets  
  **Manual check:** Deny then allow mic, pick device, hold/release PTT; hands-free speak, pause across grace, hear reply, end ⇒ correct turn sequence and no live track afterwards  
  **Baseline disposition:** M.
- 274 Late cancellation [docs/backend/VOICE.md] → Stop/End/session switch [src/ui/voice/useVoiceController.ts, R/ai_chat.rs]  
  **Existing check:** src/ui/voice/useVoiceController.test.tsx # cancels a pending native push-to-talk grant when the user stops before permission; # session identity changes are tracked without speaking stale content  
  **Manual check:** Stop when permission pending, transcript in flight and audio pending; switch sessions ⇒ no late text/audio/action applied to new session  
  **Baseline disposition:** C.
- 275 Secret protection [docs/guides/SECURITY.md, docs/backend/AI.md] → write-only credential control/private store [S/ai/CredentialControl.tsx, DB/ai_secrets.rs]  
  **Existing check:** R/tests_api/ai_authority.rs # provider_reflection_never_reaches_transcript_or_backup  
  **Manual check:** Bind synthetic marker, simulate reflecting provider error, inspect transcript, backup, diagnostics and settings ⇒ marker absent; restore needs new binding  
  **Baseline disposition:** C.
- Legacy chat presentation [docs/frontend/COMPONENTS.md §§ChatHistory–SuggestedActions] → chat history, Markdown/code copy, task links, tool badges/cards, edit/resend/retry/regenerate [src/ui/ai/AIChatPanel.tsx, src/ui/ai/chat/]  
  **Existing check:** R/tests_api/ai_response_actions.rs # regenerate_rewrites_the_turn_and_exactly_replays_without_provider; src/ui/ai/chat/MarkdownMessage.test.tsx # skips raw HTML and blocks javascript: URLs  
  **Manual check:** Render linked task, formatted code and workload card; open task, copy code, edit user turn/regenerate; reload ⇒ safe links, correct task/session and one rewritten suffix  
  **Baseline disposition:** M.

## Plugins — EP 281–292 (legacy author-facing paths `docs/plugins/API.md`, `docs/backend/PLUGINS.md`, `S/PluginsTab.tsx`; candidate operator UI `src/ui/plugins/PluginsTab.tsx`, exact routes `docs/plugins.md`).

- 281 Manifest/hash/signature/compatibility → inspect/install [crates/junban-plugin-sdk/src/{manifest,package}.rs, docs/plugins.md]  
  **Existing check:** crates/junban-plugin-sdk/src/tests.rs # package_rejects_component_hash_key_signature_domain_and_wrong_key  
  **Manual check:** Inspect valid reference and separately modified copy/incompatible manifest ⇒ valid metadata shown without installing; invalid bytes rejected  
  **Baseline disposition:** C.
- 282 Install/uninstall/enable/disable/failure → Extensions [src/ui/plugins/PluginsTab.tsx]  
  **Existing check:** E/product-plugin-author.spec.ts # operator review denies untrusted, mismatched and stale authority before a separate enable; W # a missing plugin view settles without requesting a render  
  **Manual check:** Install disabled, enable, disable, revisit bookmarked view, uninstall/cancel then confirm ⇒ contributions appear/disappear, absent view settles, core tasks unaffected  
  **Baseline disposition:** C.
- 283 Dependency IDs/ranges/order/cycles → operator package inspection/lifecycle [DB/plugin_ops/lifecycle.rs]  
  **Existing check:** DB/plugin_ops/tests.rs # opened_component_sources_bind_dependency_order_grants_and_exact_component; # dependency_replacement_rewrites_locks_and_blocks_incompatible_dependents  
  **Manual check:** Try missing/incompatible/cyclic pair, then compatible pair; disable/remove dependency first ⇒ useful refusal, dependency activates before dependent, no partially active graph  
  **Baseline disposition:** M.
- 284 Grant/revoke → Extensions permission dialog [src/ui/plugins/PluginsTab.tsx]  
  **Existing check:** src/ui/plugins/PluginsTab.test.tsx # saves exact community grants without enabling until a separate choice  
  **Manual check:** Decline, approve exact permissions, separately enable, revoke, invoke old UI ⇒ no effect before enable or after revocation; broader replacement needs review  
  **Baseline disposition:** C.
- 285 Scoped task/project/settings/events/HTTP/log → host grants [R/{plugin_callbacks,plugin_http}.rs]  
  **Existing check:** crates/junban-plugin-sdk/src/tests.rs # manifest_enforces_permission_scopes_origins_and_declaration_grants; R/plugin_callbacks.rs # plugin_callback_logs_are_redacted_and_capped  
  **Manual check:** Use benign read-only package; try declared read and ungranted mutation/destination ⇒ read succeeds, no unauthorized effect, diagnostics bounded/redacted  
  **Baseline disposition:** M.
- 286 Commands/events → palette and Automation reference [plugins/reference/automation-rust/, src/ui/plugins/contributions.tsx]  
  **Existing check:** W # verified signed plugin command opens by keyboard, validates IDs, and reports real results  
  **Manual check:** Run command with invalid then exact UUID, trigger subscribed event once, reconnect ⇒ one terminal result/effect, no stale command or feedback loop  
  **Baseline disposition:** M.
- 287 Isolated settings/KV → Extensions→plugin settings [src/ui/plugins/PluginsTab.tsx, DB/plugin_ops/]  
  **Existing check:** DB/plugin_ops/tests.rs # install_grants_settings_and_kv_use_normalized_authority  
  **Manual check:** Give two packages same key name, change one and restart; disable/re-enable then uninstall ⇒ correct isolation/persistence; uninstall removes only its own data  
  **Baseline disposition:** C.
- 288 Panels/views/status/actions → sidebar, `/ext/:id/:surface`, status [src/ui/plugins/{contributions,DeclarativeRenderer}.tsx]  
  **Existing check:** W # a signed Pomodoro cold link and its status update through four fenced actions  
  **Manual check:** Open cold link, Start/Pause/Skip/Reset, disable in another tab ⇒ status/view synchronized, stale action refused, no guest HTML/React execution. Arbitrary React D, EP:294,674–678  
  **Baseline disposition:** C.
- 289 Registry search/install → Extensions→Browse [src/ui/plugins/components/PluginBrowser.tsx, plugins/registry/]  
  **Existing check:** E/product-plugin-author.spec.ts # Extensions offers the author guide after Browse on a narrow screen (navigation only); DB/plugin_ops/tests.rs # bundled_install_requires_nonserializable_verified_registry_authority  
  **Manual check:** Disconnect external network, search for Pomodoro and a nonexistent entry, inspect signer/digest, install ⇒ genuine matching bundled entry or empty result; install does not enable. Legacy supported local files and operator-configured remote registries (`docs/backend/PLUGINS.md:284–301`); installing an external package is not browsing a remote registry.  
  **Baseline disposition:** M for offline browsing/install. D for custom/remote registries: `evidence/phase-7-context-map.md:110,324,660` explicitly scopes the browser to a signed bundled index.
- 290 Author SDKs → guide and Rust/TS starters [docs/plugin-authoring-for-ai.md, plugins/templates/]  
  **Existing check:** E/product-plugin-author.spec.ts # guide-only ${language} guest shows the exact weekly count, then disappears after disable (Rust and TS instances)  
  **Manual check:** Follow each starter independently; inspect, independently verify publisher, grant read only, enable, check known weekly count, disable ⇒ exact count and panel disappears without restart  
  **Baseline disposition:** C.
- 291 Pomodoro/automation/import [legacy `src/plugins/builtin/pomodoro/`, docs/plugins/EXAMPLES.md] → three bundled references [plugins/reference/{pomodoro-rust,automation-rust,import-typescript}/]  
  **Existing check:** W # a signed Pomodoro cold link and its status update through four fenced actions; # verified signed plugin command opens by keyboard, validates IDs, and reports real results  
  **Manual check:** Operate timer, create qualifying event, run bounded importer ⇒ timer state changes, automation applies once, imported tasks visible by ID  
  **Baseline disposition:** M.
- 292 Limits/crash containment → supervised host, Extensions health/retry [crates/junban-plugin-host/, R/plugin_runtime.rs]  
  **Existing check:** crates/junban-plugin-host/tests/containment.rs # hostile_guest_limits_are_stable_and_do_not_leak_guest_diagnostics; # eof_and_malformed_input_abort_active_callbacks_without_orphans  
  **Manual check:** Use existing bounded QA failure fixture on Linux/macOS/Windows; then create ordinary task and disable plugin ⇒ failure isolated, no orphan, no guest authority after disable  
  **Baseline disposition:** M.
- Legacy unrestricted packages/AI provider/tool extensions → signed declarative packages, independent fixed AI/automation catalogs [docs/plugins.md]  
  **Existing check:** crates/junban-plugin-host/tests/containment.rs # forbidden_wasi_authorities_are_rejected_before_compilation_or_execution  
  **Manual check:** Present old plugin to inspector ⇒ no import/execution or automatic grant  
  **Baseline disposition:** D, EP:43–46,72–75,294; `evidence/phase-7-context-map.md:112`.

## Desktop/native — EP 298–306 (legacy `README.md`, `docs/guides/{SETUP,NOTIFICATIONS}.md`, `V/QuickCapture.tsx`, `S/HostedWebAccessSection.tsx`; use an installed package, not a mocked bridge).

- 298 Five Tauri targets → deb x64, DMG Intel/ARM, NSIS x64/ARM [`.github/workflows/desktop.yml`, docs/setup.md]  
  **Existing check:** scripts/desktop-package/smoke.py # run_smoke; tests/desktop/test_matrix.py # test_never_borrows_ui_or_benchmark_observations_across_artifacts  
  **Manual check:** Install each in clean OS/user, inspect machine type, open task UI, uninstall keeping profile and reinstall ⇒ native target launches and retains task. Legacy AppImage/RPM/MSI are historical formats, not evidence for these targets; candidate EP:569–577 names target packages  
  **Baseline disposition:** M.
- 299 One in-process owner/AppData → installed app, hosted tab, discovered CLI/MCP [src-tauri/src/shell.rs, docs/setup.md]  
  **Existing check:** crates/junban-mcp/tests/mcp_stdio.rs # desktop_owner_and_discovered_mcp_share_mutations_at_the_same_revision; scripts/desktop-package/smoke.py # run_smoke  
  **Manual check:** Create browser task, edit same UUID by CLI, read via MCP, complete in installed UI, observe browser and restart ⇒ same task/revision, one profile lock/server. R2 must establish joined journey  
  **Baseline disposition:** M.
- 300 Tray/close/explicit Quit → tray menu, title bar, focused Ctrl+Q/Cmd+Q [src-tauri/src/shell/{tray.rs,quit-key.js}, src/ui/desktop/DesktopWindowFrame.tsx]  
  **Existing check:** N # the desktop titlebar follows the theme and reads window state from named native controls (renderer only); `.github/workflows/desktop.yml` # Observe the installed Linux lifecycle  
  **Manual check:** Hide, read from hosted tab, reopen via tray, explicit Quit, restart; on trayless Linux close ⇒ hosting survives hide only, no invisible locked owner on quit. Empty drag region/no Quit label intentional EP:861  
  **Baseline disposition:** M.
- 301 Login/hidden startup → Settings→Hosted login option [src-tauri/src/shell/login.rs]  
  **Existing check:** same file # exact_hidden_command_roundtrips_and_disabled_registration_is_off; N # Windows startup policy reports disabled login with OS remediation  
  **Manual check:** Toggle/read OS registration, **log out/in**, verify no main window, open once and disable across next login ⇒ one hidden owner then no autorun. Simulated hidden command is not actual login  
  **Baseline disposition:** M.
- 302 Global capture → native shortcut or `junban-desktop --quick-capture` [src/ui/desktop/{CaptureWindow.tsx,captureSubmission.ts}, src-tauri/src/shell/views.rs]  
  **Existing check:** N # capture before main replays lost tag and task receipts exactly once and keeps its draft and focus; # recovered capture text is not replayed and is cleared only after the user submits  
  **Manual check:** With main hidden and another app foreground, press registered key, enter task/tag, hide before reply, reopen/retry ⇒ centered focused window, retained draft on failure, exactly one task. Verify fallback on compositor without shortcut registration  
  **Baseline disposition:** M.
- 303 Native reminders → Settings→Features/Hosted, OS notification [src-tauri/src/shell/notifications.rs, src/ui/hooks/useReminderDelivery.ts]  
  **Existing check:** src-tauri/src/shell/notifications.rs # live_handle_survives_submission_and_saturation_until_close_expiry_or_quit; F # reminder owner lease wake/claim/settle fallback with deterministic interception  
  **Manual check:** Grant/deny on real OS; due while visible, hidden, asleep and fully quit; restart and inspect OS notification history ⇒ no alert when stopped, catch-up when running, no duplicate visible alert, fallback as configured. Accepted plugin call is not visible notification proof  
  **Baseline disposition:** M.
- 304 Same-server hosted controls → Desktop→Hosted [src/ui/desktop/DesktopHosted.tsx]  
  **Existing check:** N # the hosted browser retains host edits until an operator explicitly enables access; crates/junban-cli/tests/cli_wave2.rs # desktop_hosts_and_revision_are_shared_with_the_discovered_cli  
  **Manual check:** Stage exact MagicDNS name, enable; copy port-specific Serve command, verify browser write on desktop, disable, rotate ⇒ no second owner and no exposure to an unlisted host  
  **Baseline disposition:** M.
- 305 Updater/recovery → Desktop→About/install consent [src/ui/desktop/DesktopAbout.tsx, scripts/desktop-package/update.py]  
  **Existing check:** scripts/desktop-package/update.py # test_preinstall, run_successor; scripts/desktop-package/test_install.py # test_download_does_not_consent_when_artifact_was_requested_early  
  **Manual check:** Private A→B feed: cancel offer, reject bad signature, approve valid offer, observe process relaunch, reopen task and run signed plugin ⇒ old binaries/data preserved on cancellation/error, new pair/data work after consent; ARM64 offer alone proves none of the latter  
  **Baseline disposition:** M.
- 306 Package resources/no Node/sibling placement → installed executable and adjacent host [scripts/desktop-package/{scan,smoke}.py]  
  **Existing check:** scripts/desktop-package/test_scan.py # test_rejects_runtime_inside_disguised_nested_archives; # test_assets_must_match_fresh_production_tree_including_unlisted_files; smoke.py # test_sibling_denial  
  **Manual check:** Compare fresh assets to installed hashes, inspect process tree, weaken **disposable** sibling placement and repair ⇒ no Node/sql.js/retired sidecar, optional host refused under weak placement, core data/export preserved  
  **Baseline disposition:** M.
- Additional native backup/mic/window workflows [docs/frontend/VIEWS.md, docs/backend/VOICE.md] → native save/file picker, restart, mic consent, platform chrome [src/ui/desktop/{download.ts,microphone.ts,DesktopRestart.tsx,DesktopWindowFrame.tsx}]  
  **Existing check:** N # complete backup bytes are downloaded, picked, restored and reopened via the visible restart; src/ui/desktop/desktop-ui.test.tsx # opens an explicit desktop mic grant before capture, then stops the track and closes the grant  
  **Manual check:** Export twice to same basename; use OS picker/cancel, restore B and restart; deny/grant mic; drag/resize/maximize/restore/keyboard-close ⇒ no overwrite, no silent grant, real window state and visible workspace  
  **Baseline disposition:** M.

## Posture/release — EP 310–316

- 310 No account/telemetry/mandatory cloud [README.md] → ordinary Today and offline bundled extensions [README.md, src/App.tsx, docs/plugins.md]  
  **Existing check:** E/lazy-network-phase-6.spec.ts # ordinary / initial load fetches no AI/voice/local-model chunks or model origins; R/tests_api.rs # normal_owner_startup_constructs_no_ai_or_speech_provider_client  
  **Manual check:** Block external network, connect to local owner, capture/plan/export and inspect destinations ⇒ core remains usable; no signup, analytics, provider or model contact. The named tests do not by themselves prove zero telemetry  
  **Baseline disposition:** M.
- 311 Local-first/private paths [README.md, docs/guides/SECURITY.md] → profile defaults, discovery, local-only listener [docs/setup.md, docs/cli.md]  
  **Existing check:** R/tests_api.rs # runtime_metadata_is_private_contains_no_token_and_is_removed; crates/junban-cli/tests/discovery_session.rs # untrusted_profile_or_linked_metadata_never_falls_back_to_local_owner  
  **Manual check:** Inspect fresh disposable Unix mode/Windows ACL, second-user access, default bind and metadata after exit ⇒ only intended owner, no bearer in public output, private data intact  
  **Baseline disposition:** M.
- 312 Keyboard-only acceptance [docs/guides/ACCESSIBILITY.md] → full screen set, including every Settings category and overlays [src/ui/app/AppLayout.tsx, S/SettingsDialog.tsx]  
  **Existing check:** E/axe.spec.ts # keyboard: navigation and skip focus main; the next control keeps its visible focus; # a11y: mobile drawer traps focus, escapes, and restores menu trigger (P2-A11Y-001); E/axe-phase-6.spec.ts # a11y phase-6: call overlay End control is distinct and labelled  
  **Manual check:** Use keyboard and screen reader for connect→capture→edit→plan→backup, plugin consent/cancel and chat Stop; compare approved legacy screens incl. light/dark Today, Details, Board, Calendar, Matrix, Stats, Hosted ⇒ meaningful focus/announcements, operable without pointer; separate visual fixture from real action  
  **Baseline disposition:** M.
- 313 Source/package docs/install/uninstall [README.md, install.sh, uninstall.sh, docs/guides/SETUP.md] → source build instructions, hosted server and native packages [README.md, docs/{setup,cli,mcp}.md]  
  **Existing check:** none for fresh contributor following each OS guide  
  **Manual check:** From clean Linux/macOS/Windows follow only guide: build/start, locate private profile, stop/start, remove app without deleting data. Legacy Linux `install.sh --web/--desktop`, `junban-web status/token`, separate CLI tarball had end-user install flows; candidate documents manual build/start, not equivalent managed Linux setup/uninstall. Do not reintroduce shipped Node or advertise old packages  
  **Baseline disposition:** G8/R5.
- 314 Checksums/SBOM/provenance [README.md, docs/guides/RELEASES.md] → PR-only package evidence [`.github/workflows/desktop.yml:90–end`, scripts/desktop-package/scan.py]  
  **Existing check:** scripts/desktop-package/test_scan.py # test_assets_must_match_fresh_production_tree_including_unlisted_files (assets only); none for complete R6 evidence  
  **Manual check:** Independently hash all five RC packages and binaries, resolve SPDX components and provenance to exact source/lock/toolchain/workflow; record verification ⇒ reproducible candidate evidence, unsigned provenance labeled; current workflow uploads only evidence JSON/selected PNGs  
  **Baseline disposition:** G, R6.
- 315 Signing truth [README.md §Trust and OS signing] → README, About and setup [README.md, docs/setup.md, src/ui/desktop/DesktopAbout.tsx]  
  **Existing check:** scripts/desktop-package/test_feed.py # test_overlay_is_loopback_only_and_requires_signed_version (updater fixture only)  
  **Manual check:** Compare installation warning/docs with actual macOS/Windows signing state and updater configuration ⇒ no Developer ID/notarization/Authenticode claim, no production update endpoint/key, no bypass advice; updater signature distinct  
  **Baseline disposition:** M.
- 316 Fresh history [README.md §§Get Junban/Upgrading from v1.0.19] → workspace/package version and candidate docs [Cargo.toml, src-tauri/tauri.conf.json, README.md]  
  **Existing check:** none for fresh-history release acceptance  
  **Manual check:** Inspect package version, changelog/download references and update lineage without creating tag ⇒ `0.1.x`, no v2 packages/keys reused, no promise to migrate old DB or verify old backup. Old updater lineage, old byte/command/MCP compatibility and actual publication intentionally excluded, EP:39–50,70–78,867. No native mobile app, paid sync, collaboration or unshipped calendar OAuth belongs on RC fix list  
  **Baseline disposition:** D for legacy lineage; M for candidate version/provenance.
