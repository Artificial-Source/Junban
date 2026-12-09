# Release candidate parity inventory

The contract below compares archived Junban `5e2b2b5adc865f401843c5030285293c5fabccc5` with rewrite baseline `bcedecb4608ce069c27a2069bbe8755eb4b1b140`. Its 96 numbered rows cover each ExecPlan inventory bullet once; ten additional rows cover related legacy workflows. Historical gap statements describe that baseline, **not** the current state of the product. A named test or an expected result below is not evidence that it passed.

**Final source `d2e26517f6`: affected checks only.** The full 106-row inventory below ran on `2b603c7a80`, not on the final source. The [final hardening report](rc-hardening/d2e26517f6/README.md) and [case receipt](rc-hardening/d2e26517f6/affected.json) record 19 browser/axe, eight component and eight Rust checks passing. Installed WebKitGTK preserved unsent comment and subtask drafts when following a copied task link, then opened the destination after the draft was cleared.

**Required R1 PASS on [`2b603c7a80`](rc-screens/2b603c7a80/README.md).** All six previously unexecuted planning-dialog checks passed; the separate forced-colors/reduced-motion Provider keyboard case selected the OpenAI draft. At 320×240 a nudge arriving _after_ Restore gained focus still clipped its label (**LOW OPEN**); when the nudge was present before Tab, the label remained visible.

The [106-row matched ledger](rc-screens/2b603c7a80/inventory.csv) and inline observations below distinguish real user actions, fixture checks and downstream gates. [Named cases](rc-screens/2b603c7a80/cases.csv), [hosted keyboard](rc-screens/2b603c7a80/hosted-keyboard.csv), [installed keyboard](rc-screens/2b603c7a80/installed-keyboard.csv), [package receipts](rc-screens/2b603c7a80/receipts.json) and [installed client results](rc-screens/2b603c7a80/installed-clients.json) belong to this SHA. Physical rows remain **pending owner session**. R1 is not clearance for R2–R6.

**Historical, not current candidate evidence:** [f1f1f5e4b7 ambiguous dialog launchers and incomplete Provider journey](rc-screens/f1f1f5e4b7/README.md); [a877006697 round-one keyboard failures](rc-screens/a877006697/README.md); [aaba4a721f previous parity pass](rc-screens/aaba4a721f/README.md); [19095e143b previous parity pass](rc-screens/19095e143b/README.md); [e0223ed258 installed permission-focus blocker](rc-screens/e0223ed258/README.md); [e310cfaa14 hosted rerun](rc-screens/e310cfaa14/README.md); [f3c2b643 inventory](rc-screens/inventory-results.md), [hosted](rc-screens/hosted.md) and [installed](rc-screens/installed.md).

[Verified product gaps and decisions](rc-parity-gaps.md) correct the partial-coverage descriptions below. Each `G1`–`G8` is a repair group, not a severity or approval. `C` means baseline source/test coverage, `M` requires manual use, `G` means missing behavior, and `D` requires the referenced existing scope decision. There are 24 distinct product repair rows. Item 211 references 201; item 314 is release evidence, separate from app behavior. The source inventory also distinguishes narrower intentional exceptions within otherwise retained workflows.

On either side `V/`=`src/ui/views/`, `U/`=`src/ui/components/`, `S/`=`src/ui/views/settings/`, `TB/`=`src/plugins/builtin/timeblocking/`; candidate `R/`=`crates/junban-server/src/`, `DB/`=`crates/junban-storage/src/`, `E/`=`tests/e2e/`; `F`, `W`, `N` are respectively `E/functional.spec.ts`, `E/workspace-quality.spec.ts`, `E/desktop-renderer.functional.spec.ts`. `EP`=`goals/rust-rewrite/execplan.md`.

Use two disposable profiles, two authenticated clients, a project with two sections, two labels, parent/child tasks, overdue/today/future/unscheduled/completed/cancelled examples and a timed recurring task. Run hosted first, then installed; repeat the interactive rows with keyboard only, at desktop and phone widths, light/dark/Nord, forced colors, reduced motion and 200% zoom. Record SHA, platform, actual result and screenshot/receipt separately per row. Never photograph connection fragments, provider keys or private paths.

## Tasks and organization — EP 189–202

- 189 CRUD and status [V/Inbox.tsx, V/Cancelled.tsx] → Inbox, Details, Cancelled [V/Inbox.tsx, U/TaskDetailPanel.tsx, V/Cancelled.tsx]  
  **Existing check:** F # authenticated CRUD: create, edit, complete, uncomplete, delete; R/tests_api.rs # task_crud_status_and_list_filters  
  **Manual check:** Create, open, rename, complete, undo completion, cancel, restore, delete; reload ⇒ one task follows each status and is absent after deletion  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** CRUD and list filters; authenticated browser create/edit/complete/uncomplete/delete and cross-tab terminal updates passed. **Disposition:** R1 observed; cross-surface UUID → R2.
- 190 Fields [U/TaskMetadataSidebar.tsx] → Details [U/TaskDetailPanel.tsx]  
  **Existing check:** W # New York keeps deadline instant, clears both due fields, and uses server Today; U/MarkdownPreview.test.tsx # renders safe markdown  
  **Manual check:** Save title, Markdown, each P1–P4, due day/wall time, independent deadline and Someday; reopen, clear due ⇒ description renders safely, deadline unchanged, Someday membership correct  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** New York deadline remained independent of due day/time after clearing; edits and conflict boundaries passed. **Disposition:** R1 observed for tested fields.
- 191 Estimate/actual/dread/defaults [U/DreadLevelSelector.tsx, S/general/TaskDefaultsSection.tsx] → Details and Settings→Essentials [U/taskDraft.ts, S/EssentialsTab.tsx]  
  **Existing check:** U/TaskDetailPanel.test.tsx # saves all draft field changes in one PATCH when Save is pressed  
  **Manual check:** Set defaults, create task, save 45 estimated/30 actual and dread 5; reload ⇒ defaults applied only on creation; values survive  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Typed 45 estimated minutes and selected dread 5; both remained after reloading the task. Owner applied creation defaults unchanged on exact retry. **Disposition:** R1 observed for estimation/defaults; no independent native actual-time claim.
- 192 Projects/sections [U/AddProjectModal.tsx, V/Project.tsx] → New Project, project list, `junban project edit/archive` [U/AddProjectModal.tsx, V/Project.tsx, docs/cli.md]  
  **Existing check:** DB/tests.rs # project_section_tag_template_and_filter_crud; none for missing controls  
  **Manual check:** Create colored child with emoji, custom hex and favorite; create/rename/order sections and archive project ⇒ hierarchy/icon/order persist, archived project leaves active navigation without deleting tasks. GUI offers name, swatches and list/board; CLI or storage CRUD is not equivalent GUI coverage  
  **Baseline disposition:** G3.
  **Observed (`2b603c7a80`):** Project hierarchy/icon/color/archive and section rename/reorder/deletion survived reopening; remaining tasks retained. **Disposition:** R1 observed.
- 193 Labels [V/FiltersLabels.tsx] → Filters & Labels, Details, `junban tag edit` [V/FiltersLabels.tsx, U/TaskDetailPanel.tsx, docs/cli.md]  
  **Existing check:** W # the displayed filter example matches an overdue P1 with the work label  
  **Manual check:** Create and assign a label; open its management-row destination, then filter via `#work` ⇒ both show only tagged tasks. Candidate management row offers delete but no destination  
  **Baseline disposition:** G3.
  **Observed (`2b603c7a80`):** Keyboard and pointer returned exactly the label ID despite query-like text. The displayed filter example matched overdue P1 with work label. **Disposition:** R1 observed.
- 194 Hierarchy [U/SubtaskSection.tsx, U/TaskList.tsx] → Details inline subtask/parent search and project task handle [U/TaskDetailPanel.tsx, U/TaskItem.tsx]  
  **Existing check:** U/TaskDetailPanel.test.tsx # creates a subtask with parent_id through create mutation (P2-FE-008); U/TaskList.hierarchy.test.tsx # wires indent/outdent keyboard actions on the drag handle; DB/tests.rs # db_p2_007_overlapping_bulk_delete_dedupes_closure_and_undoes  
  **Manual check:** Nest three levels, outdent, try a cycle, delete overlapping parent/child, Undo ⇒ no cycle, orphan, duplicate restore or unrelated deletion  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Add subtask immediately focused the new child editor from the row menu at mobile and desktop widths; child creation and parent search also passed. **Disposition:** R1 observed on the joined workspace.
- 195 Relations/comments/activity [U/TaskDetailPanel.tsx] → Details→Relations/Comments/Activity [U/TaskDetailPanel.tsx]  
  **Existing check:** U/TaskDetailPanel.test.tsx # resolves relation titles and supports add/remove (P2-FE-008); # refreshes activity after adding a comment and when selecting the Activity tab  
  **Manual check:** Add/remove dependency, reject reverse cycle, add/edit/delete comment; inspect history ⇒ correct task IDs, ordered history and no phantom change  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Typed a comment, opened Activity, reloaded and saw the comment. Component relation add/remove/title and refresh-after-comment passed. **Disposition:** R1 observed for named cases.
- 196 Drag and explicit reorder [V/Board.tsx, U/TaskList.tsx] → board drag and project-list handle [V/Board.tsx, U/TaskItem.tsx]  
  **Existing check:** F # board move control is keyboard-operable across sections (P2-FE-008); U/TaskList.reorder.test.tsx # moves a middle task up and down via Alt+Arrow keys  
  **Manual check:** Move by pointer then keyboard across sections and within list, reload ⇒ precise position persists; hidden siblings retain order  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Both installed Board drags (nested grip and article padding) survived Quit/reopen; unrelated card stayed in place, and keyboard Move returned the original. Both private display jobs exited 0. **Disposition:** R1 observed; native persistence and list reorder are separate.
- 197 Bulk actions [U/BulkActionBar.tsx] → selection bar and `junban task bulk` [U/BulkActionBar.tsx, docs/cli.md]  
  **Existing check:** U/BulkActionBar.test.tsx # sends the selected catalog tag UUID, never free text; DB/tests.rs # db_p2_002_bulk_complete_cascades_pending_descendants_and_caps  
  **Manual check:** Ctrl/Shift-select three of four; complete, undo, move, tag, bulk update, delete with confirmation ⇒ only intended selection and documented descendants change  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Component passed selected tag UUID; owner bulk completion applied only to pending descendants and overlapping delete/Undo restored once. **Disposition:** R1 observed for these selections; multi-client receipts → R2.
- 198 Retry/undo/redo [src/ui/context/UndoContext.tsx] → receipt toast, command palette [src/ui/context/WorkspaceContext.tsx]  
  **Existing check:** E/product-shell.spec.ts # a lost reply stays with its draft across two tabs; same-change retry creates exactly one Undo  
  **Manual check:** Lose response after commit, retry same action, undo, redo, reload another tab ⇒ exactly one created task and one reversible change; editor text undo remains local  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** A single Undo removed a duplicated task and its reminder. The lost transport-reply retry and hidden-sibling reorder checks passed. No fresh stale-copy storage replay in this run. **Disposition:** Observed for these browser and owner checks; cross-surface receipts → R2.
- 199 Templates [S/TemplatesTab.tsx] → Settings→Templates, Quick Add [U/TemplatesSection.tsx, U/QuickAddModal.tsx]  
  **Existing check:** U/QuickAddModal.test.tsx # collects unique required variables before apply; U/TemplatesSection.test.tsx # does not expose recurrence controls **pins the gap**  
  **Manual check:** Save weekly template with `{{client}}` in title/description, priority and tags; apply twice with different values ⇒ both tasks retain independent recurrence. Candidate can apply variables but cannot author recurrence  
  **Baseline disposition:** G4.
  **Observed (`2b603c7a80`):** Custom recurrence Enter updated the picker without submitting its parent template form. Weekly templates created two independent tasks with different variables. **Disposition:** R1 observed.
- 200 Plain-language capture/query [docs/backend/PARSER.md, docs/backend/CORE.md] → inline/Quick Add and filter field [U/TaskInput.tsx, crates/junban-domain/src/{quick_entry,query}.rs]  
  **Existing check:** crates/junban-domain/tests/parsers.rs # quick_entry_preview_spans_cover_every_consumed_word_in_utf16; none for timed capture  
  **Manual check:** Compare `Return books tomorrow p2` with legacy `buy milk tomorrow at 3pm p1 #groceries +shopping`, `standup daily`, `clean house every 2 weeks`, `deep work ~2h`; inspect chips and saved detail ⇒ title stripped only of recognized intent, correct local time/project/interval/duration or explicit correction before save. `QuickEntry` has no due-time field; `@project`, `~N`, `every:weekly` are not a timed-sentence substitute  
  **Baseline disposition:** G1.
  **Observed (`2b603c7a80`):** Matched parser cases retained month/year, scores, elapsed-time titles and numeric noun phrases, and rejected qualified recurrence. Two installed timed/recurring Quick Capture records were checked after Quit; the separate three-entry literal GUI probe was not repeated. **Disposition:** Observed separately at parser and installed capture boundaries.
- 201 Search/saved/advanced filtering [V/FiltersLabels.tsx, src/ui/saved-filters.ts] → `/search`, `/filters`, `/filters/saved/:id` [U/SearchModal.tsx, V/{FiltersLabels,FilterView}.tsx]  
  **Existing check:** W # search and explicit project board survive direct links, reload, and history; DB/tests.rs # query_and_combines_two_tags_with_status_list_and_project  
  **Manual check:** Search exact task; save multi-clause filter, change its name/query, delete, watch My Views in second tab ⇒ correct matches and no stale link. Candidate `SavedFilterRow` only opens; `useCatalogMutations.ts` already exposes patch/delete  
  **Baseline disposition:** G3.
  **Observed (`2b603c7a80`):** Real edited filter reopened with matching tasks; saved edit and deletion propagated to the same deep link in another tab. **Disposition:** R1 observed.
- 202 Recurrence lifecycle [docs/backend/CORE.md §recurrence] → Details→Recurrence/preview [U/{RecurrencePicker,RecurrencePreview}.tsx]  
  **Existing check:** E/product-planning.spec.ts # the short-month successor keeps its anchor through edit, completion and Undo  
  **Manual check:** Complete Jan 31 monthly task twice through February, undo; repeat timed at DST and after modifying successor ⇒ original anchor retained, exact untouched successor reversed, changed successor protected  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** The short-month successor retained its anchor through edit, completion and Undo; reminder snooze crossed spring DST without changing due day. **Disposition:** R1 observed.
- Legacy task menu [src/ui/app/TaskContextMenu.tsx:260–379] → task row/detail [U/{TaskItem,TaskDetailPanel}.tsx]  
  **Existing check:** none for menu/duplicate/copy  
  **Manual check:** Right-click or invoke keyboard menu; set date/priority/reminder/label, move to Inbox/project/Someday, go to project, duplicate and copy link ⇒ one independent copy and link opens original. Details covers many edits, not this menu or duplicate/copy workflow  
  **Baseline disposition:** G4.
  **Observed (`2b603c7a80`):** The real installed WebKitGTK Copy link wrote a credential-free /#/tasks/<original-id> URL to the private clipboard. Following it from another task description opened the original standalone task and closed the prior overlay. Browser row menus preserved recurrence anchors and empty planning fields, supported max-length titles, and used the owner civil day for relative actions. **Disposition:** R1 observed independently in installed and hosted surfaces.

## Views and interaction — EP 206–220

- 206 Six built-ins [docs/frontend/VIEWS.md] → `/inbox`, `/today`, `/upcoming`, `/someday`, `/completed`, `/cancelled` [V/{Inbox,Today,Upcoming,Someday,Completed,Cancelled}.tsx]  
  **Existing check:** R/tests_api.rs # p2_api_003_view_presets_use_exact_server_date_semantics_and_filters; W # Matrix offers Retry after a failed read, and cancelled tasks are not completed  
  **Manual check:** Use dated/status fixture, project filter in history, expand overdue and reschedule, restore cancelled ⇒ Today includes overdue, Upcoming groups future and overdue separately, terminal histories distinguish statuses  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Keyboard Today/Inbox/Upcoming/Someday/Completed/Cancelled controls observed in all six hosted configurations. Owner CRUD/status/list filters distinguished terminal states. **Disposition:** R1 observed; cross-client status → R2.
- 207 Project list/Kanban/calendar [V/{Project,Board}.tsx, README.md board screenshot] → `/projects/:id`, `/projects/:id/board`, `/projects/:id/calendar` [V/{Project,Board,Calendar}.tsx]  
  **Existing check:** W # search and explicit project board survive direct links, reload, and history; E/product-planning.spec.ts # Board peeks at the next column, stays scrolled after a live edit and can move to the empty lane  
  **Manual check:** Open explicit layout against opposite preference; move card to empty/unsectioned lane, refresh ⇒ correct project, lane and history  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Real section toggled; named Board move reached empty lane, persisted on installed restart. Global and project calendar advanced a week. **Disposition:** R1 observed.
- 208 Calendar [V/Calendar.tsx, screenshots/calendar-dark.png] → Calendar [V/Calendar.tsx, V/calendar/]  
  **Existing check:** F # calendar Day/Week/Month modes and project-filter reuse  
  **Manual check:** Switch Day/Week/Month, previous/next/today, project filter, month end, open/complete card ⇒ correct civil dates, no other project's tasks  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Browser switched Day/Week/Month and reused project filters; approved three corresponding views passed. **Disposition:** R1 observed.
- 209 Matrix [V/Matrix.tsx, screenshots/matrix-dark.png] → `/matrix` [V/Matrix.tsx]  
  **Existing check:** F # matrix pointer/keyboard equivalent move and awaited failure  
  **Manual check:** Move pending task across four quadrants by pointer and keyboard; reject one move ⇒ correct priority/urgency persists; failure is announced without moving task  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Matrix pointer/keyboard equivalent move and awaited rejection passed. Retry restored rows; cancelled was not completed. **Disposition:** R1 observed.
- 210 Task page/modal [U/TaskDetailPanel.tsx, V/TaskPage.tsx] → Details and `/tasks/:id` [U/TaskDetailPanel.tsx:884–894, V/TaskPage.tsx]  
  **Existing check:** W # two tabs merge untouched task fields and the direct task page remains nonmodal; none for working previous/next  
  **Manual check:** Open middle of three tasks, use Previous/Next, open full page, Back, Escape ⇒ adjacent visible task without reopening list and return focus to opener. Candidate labels both arrows unavailable  
  **Baseline disposition:** G4.
  **Observed (`2b603c7a80`):** Detail arrow navigation, j/k, unsaved-draft guards, Escape and focus return passed. Separate hidden-comment and project-section-switch component cases were not run on this SHA. **Disposition:** Named current browser cases observed; supplemental components not replayed.
- 211 Filters & Labels/saved filter views [V/FiltersLabels.tsx] → Filters & Labels and `/filters/saved/:id` [V/FilterView.tsx]  
  **Existing check:** E/rc-organization.spec.ts # saved filter edits and deletion follow its open deep link in another tab; V/FilterView.test.tsx # distinguishes loading and recoverable catalog failure from a confirmed missing filter  
  **Manual check:** Open an existing saved filter, interrupt its catalog read, restore connectivity and Retry. Then delete from a second tab and reload ⇒ a read failure offers Retry without suggesting deletion; successful refresh first shows the matching tasks, then confirms absence after actual deletion.  
  **Baseline disposition:** G3 for the management workflow shared with 201; M for the independent read-failure check.
  **Observed (`2b603c7a80`):** Secondary tab tracked edited/deleted filter deep link; component distinguished loading, recoverable catalog error and confirmed absence. **Disposition:** R1 observed; error behavior is component evidence.
- 212 Productivity [V/Stats.tsx, screenshots/stats-dark.png] → `/stats` [V/Stats.tsx]  
  **Existing check:** V/Stats.test.tsx # renders Rust-derived aggregates for the normal runtime route  
  **Manual check:** Record known completions/actual minutes on two days, select period ⇒ trend, count, time and streaks agree with seeded dates  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Seeded Stats reported three completed tasks and Estimation Accuracy; Stats snapshot/axe and weekly Sunday/Monday aggregate windows passed. **Disposition:** R1 observed for seeded counts and periods, not a longitudinal live streak.
- 213 Navigation [U/{Sidebar,MobileDrawer,BottomNavBar}.tsx] → rail, More, touch drawer and bottom Add [U/{Sidebar,MobileDrawer,BottomNavBar}.tsx]  
  **Existing check:** E/product-shell.spec.ts # all five targets respond to touch while a toast is present; More opens the enabled reviews  
  **Manual check:** Collapse/expand rail, open drawer, each destination, Escape; tap all five during toast ⇒ named targets stay reachable, focus restored. Center AI/long-press and duplicate FAB replaced by Add: D, EP:865 → `evidence/wave-4-context-map.md` §A; chat/voice remain elsewhere  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Mobile and desktop navigation reached the three planning workflows. On this freeze all three approved main-region launchers opened the intended dialog; the six dialog checks passed. **Disposition:** PASS for the observed navigation and planning dialogs.
- Legacy favorites and project progress [U/Sidebar.tsx, docs/frontend/COMPONENTS.md §Sidebar] → project tree [U/Sidebar.tsx:274–351]  
  **Existing check:** none for production favorites/progress  
  **Manual check:** Favorite a view/project and complete one of two project tasks ⇒ shortcuts and live fraction/count persist; candidate progress is a QA-only name lookup  
  **Baseline disposition:** G3.
  **Observed (`2b603c7a80`):** Pinned views survived reload, and project progress followed another client's completion; pinned data excluded cancelled/Inbox tasks. **Disposition:** R1 observed.
- 214 Quick Add/search/palette/custom shortcuts [docs/frontend/SHORTCUTS.md] → overlays and Settings→Keyboard [U/{QuickAddModal,SearchModal,CommandPalette}.tsx, S/KeyboardTab.tsx]  
  **Existing check:** S/settingsParity.test.tsx # records keyboard conflicts without saving and accepts a free rebind; # records a two-key chord after a pending first key  
  **Manual check:** Record conflicting then free chord, reload, invoke palette/search/create; type in editor ⇒ conflict explained, binding persisted, text unaffected  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** The cold Command palette opened after startup and focused its labelled combobox. Saved Inbox keybindings and initial main focus with the configured project shortcut passed separately. **Disposition:** PASS: current P2-A11Y-006, B16 and project startup witnesses.
- Legacy list j/k, Enter, Escape and theme shortcut [docs/frontend/SHORTCUTS.md] → bindings [S/keyboardShortcuts.ts, U/TaskItem.tsx]  
  **Existing check:** none for legacy next/previous or toggle-theme action  
  **Manual check:** Without mouse traverse list, open middle task, return, toggle theme from workspace ⇒ focus remains on selected row and theme changes; current defaults list neither next/previous nor toggle theme  
  **Baseline disposition:** G4 for missing keyboard workflow; binding spelling need not match.
  **Observed (`2b603c7a80`):** j/k detail navigation and theme remained usable when optional views and chords were hidden; owner validated rebinding. **Disposition:** R1 observed.
- 215 Responsive [docs/guides/ACCESSIBILITY.md] → workspace, narrow drawers and settings [src/ui/app/AppLayout.tsx, S/SettingsDialog.tsx]  
  **Existing check:** E/product-visual.spec.ts # the inline correction fits at a 200%-equivalent CSS viewport in Nord  
  **Manual check:** At 320×240, 390×844, 1440×900 and 200%, open each dialog/board/calendar lane ⇒ final control reachable, no document overflow or hidden save  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Desktop and 390px hosted layouts ran. With the nudge mounted before Tab at 320×240, the Restore label was visible. With focus at 127.4 ms and nudge insertion at 492.5 ms, focus remained on Restore but its center was clipped at 950 ms and 2.1 s. **Disposition:** LOW OPEN: late-toast clipping only; not a gate blocker.
- 216 Appearance [docs/frontend/THEMES.md] → Settings→Appearance [S/AppearanceTab.tsx, src/ui/themes/manager.ts]  
  **Existing check:** F # confirmed density changes task-row spacing (P4-UI-R1)  
  **Manual check:** Switch System/light/dark/Nord, accent, density, font; reopen app ⇒ actual rows/text change and settings persist  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Light, Dark and Nord ran at both browser widths. The supplemental 1440px keyboard journey reached Dark under forced colors and reduced motion, then changed the Provider draft to OpenAI. **Disposition:** PASS for the observed themes and supplemental keyboard journey.
- 217 A11y [docs/guides/ACCESSIBILITY.md] → global shell/dialogs [src/index.css, src/ui/app/AppLayout.tsx]  
  **Existing check:** E/axe.spec.ts # keyboard: task dialog traps focus, escapes, and restores its opener; W # warning and error text have 4.5:1 contrast on actual light, dark and Nord surfaces  
  **Manual check:** Use skip link, screen reader and keyboard through nested modal; force colors/reduce motion ⇒ visible focused control, correct names/landmarks/live results, only uppermost modal receives Escape  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** All 44 approved axe cases passed. The three planning dialog name/focus/keyboard cases and their three open-dialog axe scans passed on this SHA. Native and hosted permission focus were observed before sending Enter. **Disposition:** PASS for the tested accessibility cases. Physical assistive speech pending owner session.
- 218 Large lists/loading/mutation feedback [U/TaskList.tsx, docs/frontend/COMPONENTS.md] → bounded paging, skeleton, toast, live banner [U/{TaskList,Skeleton,Toast,LiveUpdatesBanner}.tsx]  
  **Existing check:** W # project paging preserves concurrently moved hidden siblings and reaches later pages; E/product-shell.spec.ts # a denied write is not a sign-out, and an interruption before commit preserves the draft  
  **Manual check:** Scroll through >100 tasks, interrupt refresh/mutation, retry ⇒ later rows reachable, last known data/draft preserved, no false success. Paging need not copy legacy virtualization  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Later project pages were reachable while another client moved hidden siblings; denied/interrupted saves preserved draft and last known rows. **Disposition:** R1 observed; wider resync/soak → R2/R3.
- 219 Onboarding [U/OnboardingModal.tsx, U/onboarding/{StepTheme,StepPreset,StepAI}.tsx] → pristine Today example, Appearance and AI card [U/GettingStarted.tsx, src/ui/ai/{AiOnboarding,StepAI}.tsx]  
  **Existing check:** E/product-visual.spec.ts # a pristine Today teaches inline entry without opening a modal; none for production presets  
  **Manual check:** Fresh profile: choose theme/accent and Minimal/Standard/Power, skip AI or enter settings, relaunch ⇒ chosen feature set persists. EP:865 approves capture hint, not abandonment of presets; `StepAI` visual fixture is not a production wizard  
  **Baseline disposition:** G5.
  **Observed (`2b603c7a80`):** Skipping first-run setup preserved draft without changing choices; selected preset/appearance survived reopening without enabling AI. **Disposition:** R1 observed.
- 220 Sound/completion animation [U/TaskItem.tsx, U/CompletionBurst.tsx] → Settings→Features, list and Quick Wins [S/FeaturesTab.tsx, U/TaskItem.tsx, V/DopamineMenu.tsx]  
  **Existing check:** src/ui/lib/soundPolicy.test.ts # gates task events on their individual flags  
  **Manual check:** Preview volume and create/delete/complete/reminder sounds; complete list task and Quick Win with motion on/off ⇒ celebrate only committed completion and suppress motion on request. Quick Wins has confetti; ordinary task-row burst absent  
  **Baseline disposition:** G4 for row burst, M for physical sound.
  **Observed (`2b603c7a80`):** Only confirmed completion animated; tested reduced-motion case did not animate. Audible output not heard in private sessions. **Disposition:** R1 observed for motion; sound pending owner session.

## Planning, motivation and time — EP 224–233

- 224 Reminder/snooze/recurrence [docs/guides/NOTIFICATIONS.md] → Details→Reminder, Features→channels [U/ReminderSnooze.tsx, src/ui/hooks/useReminderDelivery.ts]  
  **Existing check:** E/product-planning.spec.ts # tomorrow snoozes to 09:00 across spring DST without changing the due date; DB/tests.rs # reminder_recurring_complete_creates_child_occurrence_and_undo_restores  
  **Manual check:** Set recurring timed reminder, use two tabs, snooze, complete and Undo; disable channels, deny browser permission, resume ⇒ due date unchanged, no duplicate accepted channels, terminal delivery or honest suppression, toast opens exact task  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Actual reminder edits, DST tomorrow snooze at 09:00, no due-day change, recurrence editing and visual snooze passed. **Disposition:** R1 observed; OS notification presentation pending owner session.
- 225 Plan My Day/End of Day [U/{DailyPlanningModal,DailyReviewModal}.tsx] → Today/More dialogs [same paths]  
  **Existing check:** F # Plan/EOD/Weekly dialogs focus, escape, and primary actions; U/DailyPlanningModal.test.tsx # enforces max 3 focus selection and session Set Aside exclusions  
  **Manual check:** Select three focus tasks, set one aside, carry unfinished work forward ⇒ right civil day, selection limit, no advance on failed write  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** The intended Today launchers opened Plan My Day and End of Day. Each dialog passed its name, focus containment, shell-inert and keyboard-control case and its separate serious/critical axe check. **Disposition:** PASS: four current planning accessibility assertions.
- 226 Weekly review/capacity [U/WeeklyReviewModal.tsx, V/Today.tsx] → Today→Weekly Review, Essentials→capacity [U/WeeklyReviewModal.tsx, S/EssentialsTab.tsx]  
  **Existing check:** U/WeeklyReviewModal.test.tsx # renders the Rust default Sunday week range and aggregate facts  
  **Manual check:** Set 120-minute capacity, plan 150, change week start and review prior completed week ⇒ overload and created/completed/cancelled figures match fixture  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Weekly Review opened from its Today launcher. Its name/focus/containment/keyboard case and separate open-dialog axe scan passed. Independent owner aggregate windows also passed. **Disposition:** PASS: both Weekly Review accessibility checks on this SHA.
- 227 Focus [U/FocusMode.tsx] → palette, Details, `?focus=1` [U/FocusMode.tsx]  
  **Existing check:** F # Focus Mode all-pending navigation and exit  
  **Manual check:** Start on named task, next/previous, skip, complete, Escape; focus text input during shortcut ⇒ correct task and no accidental completion  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** All-pending Focus Mode navigation and exit passed, and hosted keyboard circuit opened the focus dialog. **Disposition:** R1 observed.
- 228 Frog/Quick Wins/Task Jar [U/{EatTheFrog,TaskJar}.tsx, V/DopamineMenu.tsx] → `/dopamine-menu` [V/DopamineMenu.tsx:102–124,261–288]  
  **Existing check:** V/DopamineMenu.test.tsx # renders server-ordered quick wins and deterministic frog/jar cards  
  **Manual check:** Enable all; seed two due tasks and high-dread task; open/complete frog, pick then redraw Jar ⇒ another eligible task when possible, reduced-motion honored. Current card opens first deterministic pick only; no redraw/dismiss or Today picker  
  **Baseline disposition:** G6.
  **Observed (`2b603c7a80`):** Today and Quick Wins redrew without repetition and opened keyboard selection. Owner frog excluded future and undated tasks. **Disposition:** R1 observed.
- 229 Smart Nudges [src/ui/hooks/useNudges.ts] → Features→five rules; live toast [src/ui/hooks/useSmartNudges.ts, S/FeaturesTab.tsx]  
  **Existing check:** F # Smart Nudge session dismissal; crates/junban-domain/tests/temporal.rs # planning_capacity_and_nudge_bounds  
  **Manual check:** Independently trigger overdue, approaching deadline, stale, empty Today and overcapacity; leave idle across threshold with no write, dismiss, reopen new session ⇒ deferred initial check, periodic reevaluation, dismissal only for session. Candidate key is day/revision; its 8 s timer dismisses, not refreshes  
  **Baseline disposition:** G6.
  **Observed (`2b603c7a80`):** Nudge dismissal and the forced-color action controls were visible. With the nudge mounted before Tab at 320×240, the Restore label was visible. With focus at 127.4 ms and nudge insertion at 492.5 ms, focus remained on Restore but its center was clipped at 950 ms and 2.1 s. **Disposition:** Triggered nudge observed; late-toast label clipping remains LOW OPEN (215).
- 230 Day/week, 1–7 columns, drag/create/move/resize [TB/components/TimeblockingView.tsx] → Timeblocking [V/Timeblocking.tsx:707–752, V/timeblocking/TimelineGrid.tsx]  
  **Existing check:** F # timeblocking Day/Week CRUD move resize replan and slot membership without civil drift; none for 3D/5D  
  **Manual check:** Choose Day, 3D, 5D, Week and each supported column count; drag-create/move/resize across date boundary ⇒ actual headings and pressed button match selected span, changes persist. Current handler maps every non-Day option to Week  
  **Baseline disposition:** G2.
  **Observed (`2b603c7a80`):** Installed 5D→3D changed five actual dates into the same first three; checked across all six windows/themes. Browser timeline Day/Week CRUD, move, resize and slot membership passed. **Disposition:** R1 observed.
- 231 Blocks/slots/work hours/grid/duration [TB/components/SettingsPopover.tsx] → Timeblocking gear, slot editor, Essentials [V/timeblocking/{SettingsPopover,BlockEditorDialog}.tsx, V/Timeblocking.tsx:105–117]  
  **Existing check:** V/Timeblocking.test.tsx # uses confirmed planning work hours for the timeline bounds; # reorders slot membership through keyboard-equivalent controls; none for changing grid/duration  
  **Manual check:** Set non-hour-aligned work start, change grid and duration, add unsized block and re-open gear ⇒ rendered work bounds preserve minutes; new block length/snap follow persisted choices. Candidate prints fixed 15/30 and formats only the hour in popover  
  **Baseline disposition:** G2.
  **Observed (`2b603c7a80`):** The first timeline grid cell was used for off-hour work, and separate owner settings and concurrent workspace-field checks passed. The supplemental duration-edit component regression was not run. **Disposition:** R1 observed for joined owner and timeline checks.
- 232 Series/replan/current focus [TB/components/FocusTimer.tsx, TB/hooks/useTimeblockingBlocks.ts] → series editor/replan [V/timeblocking/{BlockEditorDialog,ReplanBanner}.tsx]  
  **Existing check:** V/Timeblocking.test.tsx # labels series editing and mutates the owner id for virtual occurrences; # surfaces locked replan semantics and awaits replan failures  
  **Manual check:** Edit recurring occurrence, replan unfinished past block leaving locked one, start focus inside a current block ⇒ one series updated, locked work untouched, countdown/status/stop available. Ordinary Focus Mode is not a block countdown  
  **Baseline disposition:** G2.
  **Observed (`2b603c7a80`):** Preview excluded nonexistent spring-forward intervals and reserved locked work/slots in their own time zones. Series target and locked replan cases passed. **Disposition:** R1 named timeblocking cases observed.
- 233 AI-assisted scheduling [TB/ai-tools.ts] → AI chat `auto_schedule_day` / `apply_auto_schedule_day` [R/ai_tool_executor.rs, docs/ai-and-voice.md]  
  **Existing check:** R/ai_tool_executor.rs # extract_preview_is_read_and_schedule_previews_do_not_mutate; src/ui/ai/chat/ToolProposalCard.test.tsx # shows every approved block including the final task id beyond generic 2k JSON  
  **Manual check:** Ask AI to schedule, reject, then approve fresh proposal ⇒ no write before approval, exact blocks after  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Lost schedule reply recovery and the owner preview JSON error envelope passed. The separate retry-until-exact-operation component case was not selected. **Disposition:** Observed in the restored browser and owner probes; not a vendor inference claim.
- Legacy **offline** auto-schedule [TB/hooks/useAutoSchedule.ts] → Timeblocking toolbar [V/Timeblocking.tsx:750–774]  
  **Existing check:** V/Timeblocking.test.tsx # labels manual block creation truthfully outside the visual-fixture route **pins difference**  
  **Manual check:** Disable AI, add unscheduled tasks and occupied time, request proposal, cancel then apply ⇒ free slots proposed without provider and written only on Apply. Candidate opens single Add Block dialog; QA-only label is not coverage  
  **Baseline disposition:** G2.
  **Observed (`2b603c7a80`):** Without a provider: preview around locked work, cancel, refuse stale schedule and resume reviewed blocks after lost reply passed. **Disposition:** R1 observed.
- Legacy block shortcuts [TB/hooks/useTimeblockingContextMenu.ts] → selected block/slot editor [V/timeblocking/BlockEditorDialog.tsx]  
  **Existing check:** V/Timeblocking.test.tsx # creates, edits, moves, resizes, and deletes blocks with awaited mutations; none for clipboard  
  **Manual check:** Link/unlink task, lock, recolor, duplicate/copy block, paste on another day, clear slot ⇒ independent copy and original untouched. Editor covers link/lock/color; clipboard/duplicate workflow missing  
  **Baseline disposition:** G2.
  **Observed (`2b603c7a80`):** Component duplicated after end, pasted independent next-day copy by keyboard and cleared only chosen slot membership. **Disposition:** R1 observed at component boundary.

## Data, settings, recovery — EP 239–247

- 239 SQLite/migrations [docs/backend/{DATABASE,STORAGE}.md] → one private profile, startup/recovery [DB/migration.rs, docs/setup.md]  
  **Existing check:** DB/migration.rs # schema_v1_worker_reopens_replays_backs_up_and_restores; # future_schema_version_is_rejected_without_mutation  
  **Manual check:** Open previous **rewrite** fixture, relaunch, inspect IDs; try future version on separate copy ⇒ one migration, verified private pre-migration copy, newer data unchanged on refusal  
  **Baseline disposition:** C. Live Markdown/sql.js and old database/receipt format D, EP:43–46,72–75.
  **Observed (`2b603c7a80`):** Existing profile/backup kept explicit choices when new preferences were absent; R1 did not perform migration or future-schema cutover. **Disposition:** R3: migration/refusal and recovery evidence.
- 240 Complete backup [docs/backend/COMPLETE_BACKUP.md] → Settings→Data: Create/Check/Restore, CLI `data backup/restore` [S/DataTab.tsx, R/tests_api/recovery.rs]  
  **Existing check:** E/product-backup.spec.ts # checks a real download on mobile without changing live tasks or requiring a restart; # cancels without uploading, then restores into a different disposable profile only after consent  
  **Manual check:** Backup A with hierarchy, tags, chats, plugin settings; check good/truncated files; cancel then restore into B over sentinel; restart ⇒ check never writes, failure preserves sentinel, success replaces B only; secrets excluded, plugins inactive pending verification  
  **Baseline disposition:** C. Old envelope D, EP:72.
  **Observed (`2b603c7a80`):** Mobile real download check left workspace intact; restore canceled without upload then replaced a second disposable profile only after consent. **Disposition:** R1 GUI observed; complete cutover/recovery → R3.
- 241 JSON/CSV/Markdown export [S/DataTab.tsx] → Settings→Data, `junban data export` [S/DataTab.tsx, DB/transfer_ops.rs]  
  **Existing check:** DB/transfer_ops.rs # transfer_paged_native_exports_reimport_lossless_text_and_tags  
  **Manual check:** Export each with Unicode, multiline description, comma-bearing tag; inspect and reimport ⇒ documented fields survive, no backup or secret material claimed  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Paged native exports reimported lossless text and tags in storage case. No secrets or old envelope compatibility claimed. **Disposition:** R1 storage behavior observed; process/file portability → R3.
- 242 Markdown/plain text/JSON/Todoist imports [S/DataTab.tsx, docs/backend/CORE.md] → Data import, CLI `data import-preview/import` [S/DataTab.tsx, crates/junban-domain/src/transfer.rs]  
  **Existing check:** crates/junban-domain/src/transfer.rs # todoist_maps_priority_and_reports_unknown_fields; DB/transfer_ops.rs # import_keeps_input_order_without_reusing_existing_sibling_ranks  
  **Manual check:** Try each documented format plus native CSV; map Todoist P4→Junban P1, project and tag; inspect multiline Markdown and warnings ⇒ matching task count/fields, unsupported fields announced  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Real Data→import replay after lost reply did not duplicate tasks; no exhaustive external-format comparison in R1. **Disposition:** R3: process-level transfer and validation.
- 243 Preview/validation [S/DataTab.tsx] → Preview→Apply [S/DataTab.tsx, docs/cli.md]  
  **Existing check:** R/tests_api.rs # import_fingerprint_conflict_reports_only_the_known_remedy; DB/transfer_ops.rs # import_late_catalog_validation_failure_is_atomic  
  **Manual check:** Preview, change bytes, submit old fingerprint; then preview and apply correct bytes ⇒ unchanged data on refusal, exactly reviewed rows on success  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Data offers preview and apply separately. Browser replay of lost import reply made no extra tasks; refusing invalid cutover stays separate. **Disposition:** R3: fingerprint mismatch, no partial effects.
- 244 Settings [S/{FeaturesTab,AppearanceTab}.tsx, S/general/] → Essentials/Appearance/Features/Keyboard [S/{EssentialsTab,AppearanceTab,FeaturesTab,KeyboardTab}.tsx]  
  **Existing check:** S/settingsParity.test.tsx # uses ConfirmDialog when confirm_before_delete is true; F # confirmed density changes task-row spacing (P4-UI-R1)  
  **Manual check:** Change startup view, week start/timezone/12–24 h/date, task defaults, sounds, nudges, capacity; reload another tab ⇒ visible behavior follows values. Legacy individually hid sections/board/deadlines/duration/comments/chords/filters and offered Enable All/reset; candidate Features offers different six switches  
  **Baseline disposition:** G5 for these switches; M for remaining preferences.
  **Observed (`2b603c7a80`):** Confirmed density changed live spacing; switches preserved independent settings; disabling and restoring deadlines kept original data. Features comparator passed. **Disposition:** R1 observed; physical presentation pending owner session.
- 245 Redacted errors [S/{ErrorLogPanel,AboutTab}.tsx] → Diagnostics [S/DiagnosticsTab.tsx, R/diagnostics.rs]  
  **Existing check:** R/diagnostics.rs # redacts_token_authorization_bearer_userinfo_and_query; R/tests_api.rs # diagnostics_ring_records_auth_failures_and_supports_clear  
  **Manual check:** Trigger harmless failed request using synthetic markers, filter/refresh/clear; seek Copy report with frontend error and runtime/version ⇒ no URL secrets, usable support report. Current screen exposes server ring and Clear, not combined copy report/system counts/credits  
  **Baseline disposition:** G8.
  **Observed (`2b603c7a80`):** Redacted support text persisted across desktop→390px and Clear→Cancel; actual Clear removed old entries after reload. Diagnostics comparator passed. **Disposition:** R1 observed; broader diagnostics and secret redaction → R3.
- 246 Hosted administration [README.md §Optional hosted access, S/HostedWebAccessSection.tsx] → Settings→Hosted, `junban server hosts get/set`, `server rotate-token` [S/HostedTab.tsx, src/ui/desktop/DesktopHosted.tsx]  
  **Existing check:** W # hosted settings keep CLI pins read-only and retain a rejected custom draft; R/tests_api.rs # exact_raw_host_is_required_and_forwarded_host_is_ignored  
  **Manual check:** Add exact host, reject wildcard/port, disable/re-enable retained host, copy Serve command, cancel then rotate on disposable profile ⇒ loopback retained, startup pins immutable, old credentials stop working; Junban never executes Tailscale  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Pinned hostnames stayed read-only; rejected custom draft stayed in editor. Hosted keyboard reached token rotation confirmation without rotation. **Disposition:** R1 controls observed; authority/revocation → R3.
- 247 Multi-client/stale edit [docs/frontend/API_LAYER.md] → all workspace surfaces [src/ui/context/WorkspaceContext.tsx, U/TaskDetailPanel.tsx]  
  **Existing check:** F # cross-tab SSE convergence covers create, update, completion reversal, and delete; U/TaskDetailPanel.test.tsx # blocks a same-field remote conflict until the user chooses the latest value  
  **Manual check:** Two clients edit same/different fields, disconnect/reconnect with dirty draft ⇒ unrelated fields merge, conflict requires choice, no lost task/duplicate receipt  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Fresh hosted SSE create/edit/complete/reopen/delete propagated. The private desktop, installed CLI and discovered/scoped MCP observed the same task; the official client patched the same ID. **Disposition:** R1 current seams observed; joined browser, native and four-surface revision corpus → R2.
- Legacy welcome→backup recovery and failed startup [U/OnboardingModal.tsx, docs/guides/TROUBLESHOOTING.md] → normal Data restore, native boot recovery, CLI recovery status [S/DataTab.tsx, src-tauri/boot/, docs/setup.md]  
  **Existing check:** R/tests_api/recovery.rs # restore_failures_after_quiescence_never_reopen_normal_admission  
  **Manual check:** Fresh profile restore before first capture; separately open failed-start fixture ⇒ explicit supported recovery without writing through normal UI or requiring onboarding completion; old sql.js cutover intentionally not reproduced, EP:72  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Fresh Today offered first capture; Data permitted checked restore into a second disposable profile. No failed native startup induced. **Disposition:** R3/R6: failed startup and recovery.

## CLI, MCP and agent integration — EP 251–257

- 251 Commands [docs/backend/CLI.md] → `junban task`, `project`, `tag`, `reminder`, `plan` [docs/cli.md]  
  **Existing check:** crates/junban-cli/tests/cli_wave2.rs # task_project_tag_export_backup_round_trip_on_temporary_owner; crates/junban-mcp/tests/mcp_stdio.rs # modern_discovery_and_first_reminder_preserve_due_date  
  **Manual check:** Add project/tag/task, set first reminder, snooze/dismiss, list daily/EOD/weekly/calendar/stats/nudges; compare GUI ⇒ same IDs, civil day, due date and revision  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** The installed CLI changed the task by its exact UUID; native Quick Capture read back the absolute due instant, wall time, project and tag. The prior CLI ergonomics/export families were not rerun. **Disposition:** Installed CLI observed; additional process cases not replayed.
- 252 Human/JSON [docs/backend/CLI.md] → `junban [--json] task list/status` [docs/cli.md]  
  **Existing check:** crates/junban-cli/tests/cli_human_output.rs # ergonomic_human_output_is_concise_and_json_unchanged; crates/junban-cli/tests/cli_status.rs # json_error_is_one_json_value_with_nonzero_exit  
  **Manual check:** Pipe success/error/help/version separately through JSON reader; compare human output ⇒ one value, proper exit codes, readable bounded rows, no progress on stdout  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Installed CLI returned a parsed JSON mutation for the original task. Five official SDK stdio frames parsed cleanly. No new human-output or malformed-argument process receipt. **Disposition:** Machine results observed; broader CLI text/error contract not replayed.
- 253 Catalog [docs/backend/{CLI,MCP}.md] → `junban tools list`, `tool call`, MCP `tools/list` [docs/{cli,mcp}.md]  
  **Existing check:** crates/junban-cli/tests/cli_wave2.rs # tools_list_json_is_versioned_and_deterministic  
  **Manual check:** Discover with same scopes; use displayed schema/example with real UUID ⇒ equivalent authorized inventory; operator tools never leak to MCP  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Before and after activating real signed Pomodoro, each installed catalog retained its own digest. The 26 read-scope CLI names matched the read-only MCP session; the local MCP list contained 75 tools. **Disposition:** R1 observed with current executable digests; separate catalog Rust tests not replayed.
- 254 Persistent tools/resources/prompts [docs/backend/MCP.md] → native `junban-mcp` stdio [docs/mcp.md]  
  **Existing check:** crates/junban-mcp/tests/mcp_stdio.rs # initialize_capabilities_tools_resources_prompts_and_eof_cleanup  
  **Manual check:** Official client initialize/list/call; read `junban://today`, paged task/project details, use `plan-my-day`, `triage-inbox`, `weekly-review`; EOF and reconnect ⇒ correct data, prompts read only, no orphan owner. Daily review/overdue/stats workflows also reachable via catalog, not necessarily old URI/prompt  
  **Baseline disposition:** C. MCP HTTP D: EP:254,458–480 and `evidence/phase-5-context-map.md:53`; owner HTTP is not MCP HTTP.
  **Observed (`2b603c7a80`):** The installed persistent stdio client listed resources and prompts, read the task UUID created in the owner and exercised plan-my-day, triage-inbox and weekly-review. Official scoped SDK read and edited that same task; EOF was clean. **Disposition:** R1 real stdio and SDK observed; broader client corpus → R2. MCP over HTTP is an intentional exclusion.
- 255 IDs/date/bounds [docs/backend/CLI.md, docs/backend/MCP.md] → `task get`, `list_tasks`, reminder tools [docs/{cli,mcp}.md]  
  **Existing check:** crates/junban-cli/tests/cli_wave2.rs # malformed_input_and_dates_fail_closed; crates/junban-mcp/tests/mcp_stdio.rs # blank_title_and_self_relation_report_validation_fields  
  **Manual check:** Use two identical titles; address exact UUID, invalid UUID/date, offset instant, unsupported confirmation ⇒ no fuzzy writes, field-specific bounded errors, due day unaffected  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Installed CLI and MCP resolved the same task UUID. Timed Quick Capture readback distinguished a civil due time from a UTC deadline. Separate malformed-ID/date CLI process tests were not replayed. **Disposition:** R1 matched UUID and date-boundary observations; broader error corpus → R2.
- 256 One skill [`.agents/skills/junban/SKILL.md`, README.md] → same path plus docs/{cli,mcp}.md  
  **Existing check:** none for installing and following skill unaided  
  **Manual check:** Load skill from clone in fresh assistant; ask read-only for Today, then one-shot operator status and scoped MCP write in separate profile ⇒ chooses correct transport, discovers ID, does not request raw token  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Created an assistant credential through the installed CLI without printing it. A real official SDK peer used its privately supplied file; a guide-only operator exercise was not part of R1. **Disposition:** R1 actual scoped connection observed; independent instruction-only onboarding → R5.
- 257 Scoped credentials/no diagnostic stdout [docs/backend/MCP.md, docs/guides/SECURITY.md] → `auth create/list/revoke`, explicit server+private credential file [docs/cli.md]  
  **Existing check:** crates/junban-cli/tests/cli_auth.rs # auth_create_list_revoke_round_trip_keeps_token_off_stdout; crates/junban-mcp/tests/mcp_stdio.rs # revocation_fail_closes_live_session  
  **Manual check:** Create read-only credential, attempt write, revoke while MCP connected, list again ⇒ fail closed without profile elevation or extra stdout; record only metadata  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** The official SDK peer edited the original task, then its next edit returned authentication_required after live revocation by the installed CLI. Five protocol frames validated; EOF and owner Quit were clean. **Disposition:** R1 observed for this installed session; additional scope unit tests not replayed.
- Legacy registration of plugin-provided assistant tools [docs/backend/MCP.md, docs/plugins/API.md §§AI provider/tool] → Extensions commands versus fixed catalog [docs/plugins.md]  
  **Existing check:** crates/junban-cli/tests/cli_wave2.rs # tools_list_json_is_versioned_and_deterministic  
  **Manual check:** Enable plugin command; compare palette and agent discovery ⇒ only palette expands  
  **Baseline disposition:** D: EP Phase 7 accepted scope, `evidence/phase-7-context-map.md:38,112`; do not add operator grants to MCP to simulate parity.
  **Observed (`2b603c7a80`):** Local operator MCP and CLI listings had identical before/after digests after installing, granting and enabling Pomodoro; its real Reset rendered 25:00. No Pomodoro or plugin management name appeared in MCP tools. **Disposition:** R1 observed: plugin commands are not agent tools by design.

## AI and voice — EP 263–275

- 263 Optional streamed chat [docs/backend/AI.md] → `/ai-chat` [src/ui/ai/AIChatRoute.tsx, R/ai_chat.rs]  
  **Existing check:** src/ui/ai/transport.test.ts # streams createAiResponse with fetch SSE, retained operation id, and no auto-retry; E/lazy-network-phase-6.spec.ts # ordinary / initial load fetches no AI/voice/local-model chunks or model origins  
  **Manual check:** Start disabled, enable consenting loopback provider, stream and Stop ⇒ incremental text, terminal state, no background provider access when off  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Hosted and installed chats returned loopback SSE replies; renamed hosted history survived reload. Installed history opened and closed at all six configurations. Ordinary startup fetched no model origins or optional chunks; cancellation case passed. **Disposition:** R1 observed; synthetic provider, not vendor inference.
- 264 Sessions/memories/instructions/briefing [docs/backend/AI.md, S/ai/] → history/settings [src/ui/ai/AIChatPanel.tsx, S/ai/{AiTab,MemoryEditor}.tsx]  
  **Existing check:** R/tests_api/ai_response_actions.rs # daily_briefing_is_assistant_only_and_replays_after_disable; src/ui/ai/transport.test.ts # creates memories and deletes credentials with exact routes  
  **Manual check:** New/rename/switch/delete chat, add/edit/forget memory, set instructions, trigger briefing twice same day; relaunch ⇒ surviving history and explicit memories persist, one briefing, no implicit mutation  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Hosted renamed a real chat session and read it after reload. Owner session/memory create/update/delete/retry and once-daily briefing passed. **Disposition:** R1 observed.
- 265 Injected task/project/schedule context [docs/backend/AI.md; EP approved `evidence/phase-6-context-map.md:162`] → focused-task link and bounded conversation context [R/ai_chat.rs:241–255, R/ai_context.rs:100–183]  
  **Existing check:** R/ai_context.rs # deterministic_history_truncation_keeps_current_and_newest_messages; none for automatic project/schedule injection  
  **Manual check:** Seed synthetic project/block, open chat from task; inspect **first** request at consenting loopback provider before tools ⇒ focused task plus promised bounded planning context, no secrets. Assembly accepts focused task, history, memories/instructions but no project/schedule snapshot; tool retrieval is distinct  
  **Baseline disposition:** G7.
  **Observed (`2b603c7a80`):** first_chat_request_includes_only_bounded_planning_fields passed: first provider request contained bounded planning context before tools. **Disposition:** R1 observed at the owner boundary.
- 266 Task/project/tag/reminder/planning/scheduling tools [docs/backend/AI.md] → chat proposal/result cards [R/{ai_tool_registry,ai_tool_executor}.rs, src/ui/ai/chat/ToolProposalCard.tsx]  
  **Existing check:** R/tests_api/optional_authority.rs # ai_replan_approval_rejects_stale_targets; # ai_replan_approval_applies_unchanged_review_once  
  **Manual check:** Request one read and mutation per family; reject then approve, alter target before approving old proposal ⇒ reads immediate, exact consent produces one change, stale decision refused  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Owner applied unchanged reviewed replan once, rejected stale target. Approval identities retained across ambiguous component errors. **Disposition:** R1 observed for tested tool/approval cases; not every remote vendor.
- 267 Extraction/follow-up/priority/pattern/workload/organization/energy [U/ExtractTasksModal.tsx, docs/backend/AI.md] → chat extraction/analysis tools and suggestions [R/ai_tool_executor.rs:783–824, src/ui/ai/tool-meta.ts, src/ui/ai/AIChatPanel.tsx]  
  **Existing check:** R/ai_tool_executor.rs # extract_preview_is_read_and_schedule_previews_do_not_mutate; none for selection dialog  
  **Manual check:** Paste notes with two actions and a question; select one, edit fields/project, ask priority, workload, energy and follow-up ⇒ only selected task created with reviewed fields; analyses nonmutating. Current extractor returns titles/count, not legacy select-all/deselect/review-per-task flow  
  **Baseline disposition:** G7.
  **Observed (`2b603c7a80`):** Offline extraction canceled without writes, then created only selected edited task. Owner preview did not mutate. **Disposition:** R1 observed for reviewed extraction; provider-derived suggestions not a live-vendor claim.
- 268 Discovery, timeout, retry/cancel/failure [S/AITab.tsx, docs/backend/AI.md] → Settings→AI, chat Stop/retry [S/ai/AiTab.tsx, crates/junban-ai/tests/provider_contract.rs]  
  **Existing check:** S/ai/AiTab.test.tsx # discovers models only after explicit user action; crates/junban-ai/tests/provider_contract.rs # no_retry_after_body_acceptance_and_retry_after_is_capped  
  **Manual check:** Discover, simulate timeout before/after first response, cancel, retry safe failure ⇒ bounded explanation, no duplicate accepted run. Select unloaded LM Studio model ⇒ legacy `AITab.tsx:125–149` requested load; current offers discovery/manual ID, not equivalent load action  
  **Baseline disposition:** G7 for load; M for live providers.
  **Observed (`2b603c7a80`):** Offline LM Studio discovery fell back when native listings were unusable, and load confirmation respected the 120-second boundary. Existing cancel and timeout/retry cases passed independently. **Disposition:** R1 provider fixture/owner, not vendor inference.
- 269 Named presets [docs/backend/AI.md] → Settings→AI provider menu [S/ai/AiTab.tsx, docs/ai-and-voice.md]  
  **Existing check:** crates/junban-ai/tests/provider_authority.rs # every_domain_preset_has_exactly_one_runtime_descriptor; crates/junban-ai/tests/provider_runtime.rs # fragmented_sse_all_four_families  
  **Manual check:** Enumerate OpenAI, Anthropic, OpenRouter, Ollama, LM Studio, DeepSeek, Gemini, Mistral, Kimi, DashScope, Groq, ZAI; select model and send consented test prompt per permitted endpoint ⇒ correct origin/auth/wire family or explicit unavailable; local presets loopback only  
  **Baseline disposition:** M, not evidence of live vendor success.
  **Observed (`2b603c7a80`):** On the separate 1440×900 desktop path, Dark, forced colors and reduced motion were active; the keyboard reached the Provider selector and selected OpenAI as a draft. Loopback chat was checked independently. **Disposition:** PASS: supplemental Provider keyboard case observed on this SHA; no vendor credentials or live inference claimed.
- 270 Custom endpoint/auth [S/AITab.tsx] → Settings→AI→Custom/credential [S/ai/{AiTab,CredentialControl}.tsx]  
  **Existing check:** R/tests_api/ai_authority.rs # stale_credential_destination_preserves_binding  
  **Manual check:** Confirm custom destination, bind test credential, change destination before bind, try non-loopback HTTP ⇒ stale binding rejected, existing binding retained. Legacy pasted “OAuth Token”/consumer subscription login D: EP:270,277 and approved `evidence/phase-6-context-map.md:30–31,144`; not a broken browser OAuth redirect  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Bound AI credentials blocked unapproved destination transitions before network. No real credentials collected. **Disposition:** R1 owner observed; old consumer OAuth excluded by decision.
- 271 STT/TTS [docs/backend/VOICE.md] → Settings→Voice, chat mic/speak [S/voice/VoiceTab.tsx, src/ui/voice/cloud-speech.ts]  
  **Existing check:** src/ui/voice/cloud-speech.test.ts # posts multipart audio with exact field name and MIME, no retry; # posts strict {text} for TTS and validates no-store binary type/size  
  **Manual check:** Speak synthetic phrase then play answer, switch off “Speak responses” ⇒ transcript arrives once; independent playback toggle respected  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Hosted read-aloud toggle changed and was restored; QA PTT denial and isolated adapter contracts passed. No audio actually heard. **Disposition:** Physical mic/playback pending owner session.
- 272 Speech adapters/models [docs/backend/VOICE.md] → Browser, OpenAI/Groq STT/TTS, Inworld TTS, local Whisper/Kokoro/Piper [docs/ai-and-voice.md, S/voice/LocalModelCard.tsx]  
  **Existing check:** E/acceptance-phase-6-local-voice.spec.ts # real Chromium hash-verified Whisper/Kokoro/Piper inference acceptance; R/tests_api/tests_voice_api.rs # cloud_speech_routes_authorize_parse_and_validate_before_egress  
  **Manual check:** Consent/download one pinned model, infer offline, remove/corrupt it; compare Browser/cloud destinations ⇒ no silent fallback or unapproved egress, Inworld not offered for STT. Replacement Piper voice D for old weights only, EP:890  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Voice settings and local-model consent controls accessible; scoped cloud-speech parsing/validation passed offline. No model downloaded or inferred in this R1 session. **Disposition:** R1 UI/adapter observed; no live cloud/model evidence implied.
- 273 PTT/VAD/two-way call [U/VoiceCallOverlay.tsx, docs/backend/VOICE.md] → Chat mic/phone, Settings→Voice device/grace [src/ui/voice/{VoiceButton,VoiceCallOverlay,useVoiceController}.tsx; controller `.ts`]  
  **Existing check:** src/ui/voice/VoiceCallOverlay.test.tsx # renders listening/thinking/speaking/grace/error states; E/functional-phase-6-voice.spec.ts # phase-6 PTT permission denied shows guidance without logging secrets  
  **Manual check:** Deny then allow mic, pick device, hold/release PTT; hands-free speak, pause across grace, hear reply, end ⇒ correct turn sequence and no live track afterwards  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Private voice fixture needed neither mic nor provider; End cleaned up without retry and denial displayed guidance. **Disposition:** R1 simulated call controls observed; actual device/duplex pending owner session.
- 274 Late cancellation [docs/backend/VOICE.md] → Stop/End/session switch [src/ui/voice/useVoiceController.ts, R/ai_chat.rs]  
  **Existing check:** src/ui/voice/useVoiceController.test.tsx # cancels a pending native push-to-talk grant when the user stops before permission; # session identity changes are tracked without speaking stale content  
  **Manual check:** Stop when permission pending, transcript in flight and audio pending; switch sessions ⇒ no late text/audio/action applied to new session  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Pending native PTT grant canceled before permission; late call fence did not restart. Changed chat session rejected late stream callback. **Disposition:** R1 observed at controller boundary.
- 275 Secret protection [docs/guides/SECURITY.md, docs/backend/AI.md] → write-only credential control/private store [S/ai/CredentialControl.tsx, DB/ai_secrets.rs]  
  **Existing check:** R/tests_api/ai_authority.rs # provider_reflection_never_reaches_transcript_or_backup  
  **Manual check:** Bind synthetic marker, simulate reflecting provider error, inspect transcript, backup, diagnostics and settings ⇒ marker absent; restore needs new binding  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Provider reflection test suppressed fragmented credential before emission/persistence; Diagnostics report did not contain synthetic secrets. **Disposition:** R1 observed; backup/restore secret handling → R3.
- Legacy chat presentation [docs/frontend/COMPONENTS.md §§ChatHistory–SuggestedActions] → chat history, Markdown/code copy, task links, tool badges/cards, edit/resend/retry/regenerate [src/ui/ai/AIChatPanel.tsx, src/ui/ai/chat/]  
  **Existing check:** R/tests_api/ai_response_actions.rs # regenerate_rewrites_the_turn_and_exactly_replays_without_provider; src/ui/ai/chat/MarkdownMessage.test.tsx # skips raw HTML and blocks javascript: URLs  
  **Manual check:** Render linked task, formatted code and workload card; open task, copy code, edit user turn/regenerate; reload ⇒ safe links, correct task/session and one rewritten suffix  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Actual loopback conversation renamed/reloaded its history; fixture comparisons covered code/tool cards, history and focused-task affordances. **Disposition:** R1 observed for these cases, not a clipboard or vendor claim.

## Plugins — EP 281–292 (legacy author-facing paths `docs/plugins/API.md`, `docs/backend/PLUGINS.md`, `S/PluginsTab.tsx`; candidate operator UI `src/ui/plugins/PluginsTab.tsx`, exact routes `docs/plugins.md`).

- 281 Manifest/hash/signature/compatibility → inspect/install [crates/junban-plugin-sdk/src/{manifest,package}.rs, docs/plugins.md]  
  **Existing check:** crates/junban-plugin-sdk/src/tests.rs # package_rejects_component_hash_key_signature_domain_and_wrong_key  
  **Manual check:** Inspect valid reference and separately modified copy/incompatible manifest ⇒ valid metadata shown without installing; invalid bytes rejected  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Real signed bundled package installed from registry; grants listed and initially inactive. R1 did not modify the package or simulate incompatible bytes. **Disposition:** R3/R5: package verification and author workflow.
- 282 Install/uninstall/enable/disable/failure → Extensions [src/ui/plugins/PluginsTab.tsx]  
  **Existing check:** E/product-plugin-author.spec.ts # operator review denies untrusted, mismatched and stale authority before a separate enable; W # a missing plugin view settles without requesting a render  
  **Manual check:** Install disabled, enable, disable, revisit bookmarked view, uninstall/cancel then confirm ⇒ contributions appear/disappear, absent view settles, core tasks unaffected  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** After the installed Install control disappeared, AT-SPI passively observed Review permissions before any further key. Enter opened consent; approval enabled the real timer. Hosted passive focus and permission checks passed too. **Disposition:** R1 observed, historical focus blocker not reproduced.
- 283 Dependency IDs/ranges/order/cycles → operator package inspection/lifecycle [DB/plugin_ops/lifecycle.rs]  
  **Existing check:** DB/plugin_ops/tests.rs # opened_component_sources_bind_dependency_order_grants_and_exact_component; # dependency_replacement_rewrites_locks_and_blocks_incompatible_dependents  
  **Manual check:** Try missing/incompatible/cyclic pair, then compatible pair; disable/remove dependency first ⇒ useful refusal, dependency activates before dependent, no partially active graph  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** R1 did not create a cyclic/incompatible dependency graph. **Disposition:** R3: ordering/refusal and partial activation.
- 284 Grant/revoke → Extensions permission dialog [src/ui/plugins/PluginsTab.tsx]  
  **Existing check:** src/ui/plugins/PluginsTab.test.tsx # saves exact community grants without enabling until a separate choice  
  **Manual check:** Decline, approve exact permissions, separately enable, revoke, invoke old UI ⇒ no effect before enable or after revocation; broader replacement needs review  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** The installer listed five permissions. Only explicit review and approval enabled the bundled timer. The unbroken installed keyboard journey reached Review permissions directly after Install. **Disposition:** R1 UI observed; negative privilege and revocation enforcement → R3/R5.
- 285 Scoped task/project/settings/events/HTTP/log → host grants [R/{plugin_callbacks,plugin_http}.rs]  
  **Existing check:** crates/junban-plugin-sdk/src/tests.rs # manifest_enforces_permission_scopes_origins_and_declaration_grants; R/plugin_callbacks.rs # plugin_callback_logs_are_redacted_and_capped  
  **Manual check:** Use benign read-only package; try declared read and ungranted mutation/destination ⇒ read succeeds, no unauthorized effect, diagnostics bounded/redacted  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** R1 acted only on synthetic tasks with an explicitly enabled plugin. No broader capability or network-authority claim from this. **Disposition:** R3: capability allow/deny and isolation.
- 286 Commands/events → palette and Automation reference [plugins/reference/automation-rust/, src/ui/plugins/contributions.tsx]  
  **Existing check:** W # verified signed plugin command opens by keyboard, validates IDs, and reports real results  
  **Manual check:** Run command with invalid then exact UUID, trigger subscribed event once, reconnect ⇒ one terminal result/effect, no stale command or feedback loop  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Signed command opened by keyboard, rejected invalid UUID, completed exact task and fenced stale session. Event/replay not inferred from command. **Disposition:** R1 command observed; event and replay → R2/R3.
- 287 Isolated settings/KV → Extensions→plugin settings [src/ui/plugins/PluginsTab.tsx, DB/plugin_ops/]  
  **Existing check:** DB/plugin_ops/tests.rs # install_grants_settings_and_kv_use_normalized_authority  
  **Manual check:** Give two packages same key name, change one and restart; disable/re-enable then uninstall ⇒ correct isolation/persistence; uninstall removes only its own data  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Pomodoro settings rendered in approved screenshot; this is not proof of store isolation. **Disposition:** R3: two-package KV, restart and removal.
- 288 Panels/views/status/actions → sidebar, `/ext/:id/:surface`, status [src/ui/plugins/{contributions,DeclarativeRenderer}.tsx]  
  **Existing check:** W # a signed Pomodoro cold link and its status update through four fenced actions  
  **Manual check:** Open cold link, Start/Pause/Skip/Reset, disable in another tab ⇒ status/view synchronized, stale action refused, no guest HTML/React execution. Arbitrary React D, EP:294,674–678  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Signed timer cold link and status followed Start, Pause, Skip and Reset; disabled view made no render requests. **Disposition:** R1 observed; signed declarative replacement, not arbitrary guest UI.
- 289 Registry search/install → Extensions→Browse [src/ui/plugins/components/PluginBrowser.tsx, plugins/registry/]  
  **Existing check:** E/product-plugin-author.spec.ts # Extensions offers the author guide after Browse on a narrow screen (navigation only); DB/plugin_ops/tests.rs # bundled_install_requires_nonserializable_verified_registry_authority  
  **Manual check:** Disconnect external network, search for Pomodoro and a nonexistent entry, inspect signer/digest, install ⇒ genuine matching bundled entry or empty result; install does not enable. Legacy supported local files and operator-configured remote registries (`docs/backend/PLUGINS.md:284–301`); installing an external package is not browsing a remote registry.  
  **Baseline disposition:** M for offline browsing/install. D for custom/remote registries: `evidence/phase-7-context-map.md:110,324,660` explicitly scopes the browser to a signed bundled index.
  **Observed (`2b603c7a80`):** Hosted and installed signed registry journeys exercised passive permission focus. The controlled two-entry glyph fixture changed computed backgrounds between light and dark. No new static detector scan is claimed. **Disposition:** Observed for the bundled registry and named glyph test.
- 290 Author SDKs → guide and Rust/TS starters [docs/plugin-authoring-for-ai.md, plugins/templates/]  
  **Existing check:** E/product-plugin-author.spec.ts # guide-only ${language} guest shows the exact weekly count, then disappears after disable (Rust and TS instances)  
  **Manual check:** Follow each starter independently; inspect, independently verify publisher, grant read only, enable, check known weekly count, disable ⇒ exact count and panel disappears without restart  
  **Baseline disposition:** C.
  **Observed (`2b603c7a80`):** Author-guide is separate from application rendering; R1 did not independently build either starter. **Disposition:** R5: independent Rust/TypeScript guide-only trials.
- 291 Pomodoro/automation/import [legacy `src/plugins/builtin/pomodoro/`, docs/plugins/EXAMPLES.md] → three bundled references [plugins/reference/{pomodoro-rust,automation-rust,import-typescript}/]  
  **Existing check:** W # a signed Pomodoro cold link and its status update through four fenced actions; # verified signed plugin command opens by keyboard, validates IDs, and reports real results  
  **Manual check:** Operate timer, create qualifying event, run bounded importer ⇒ timer state changes, automation applies once, imported tasks visible by ID  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Real signed Pomodoro timer and bulk-complete command changed their intended targets; event automation not inferred from a listing. **Disposition:** R1 observed for two sample actions; signed event runtime → R2/R3/R5.
- 292 Limits/crash containment → supervised host, Extensions health/retry [crates/junban-plugin-host/, R/plugin_runtime.rs]  
  **Existing check:** crates/junban-plugin-host/tests/containment.rs # hostile_guest_limits_are_stable_and_do_not_leak_guest_diagnostics; # eof_and_malformed_input_abort_active_callbacks_without_orphans  
  **Manual check:** Use existing bounded QA failure fixture on Linux/macOS/Windows; then create ordinary task and disable plugin ⇒ failure isolated, no orphan, no guest authority after disable  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** No hostile guest was executed during R1 screen checks. **Disposition:** R3/R6: platform-specific containment/cleanup.
- Legacy unrestricted packages/AI provider/tool extensions → signed declarative packages, independent fixed AI/automation catalogs [docs/plugins.md]  
  **Existing check:** crates/junban-plugin-host/tests/containment.rs # forbidden_wasi_authorities_are_rejected_before_compilation_or_execution  
  **Manual check:** Present old plugin to inspector ⇒ no import/execution or automatic grant  
  **Baseline disposition:** D, EP:43–46,72–75,294; `evidence/phase-7-context-map.md:112`.
  **Observed (`2b603c7a80`):** The signed declarative timer executed and rendered in the installed owner; the full installed MCP tool list stayed unchanged. The unrestricted legacy provider/plugin model is intentionally excluded. **Disposition:** Scope decision confirmed against the fixed automation catalog; R3/R6 denial receipts remain separate.

## Desktop/native — EP 298–306 (legacy `README.md`, `docs/guides/{SETUP,NOTIFICATIONS}.md`, `V/QuickCapture.tsx`, `S/HostedWebAccessSection.tsx`; use an installed package, not a mocked bridge).

- 298 Five Tauri targets → deb x64, DMG Intel/ARM, NSIS x64/ARM [`.github/workflows/desktop.yml`, docs/setup.md]  
  **Existing check:** scripts/desktop-package/smoke.py # run_smoke; tests/desktop/test_matrix.py # test_never_borrows_ui_or_benchmark_observations_across_artifacts  
  **Manual check:** Install each in clean OS/user, inspect machine type, open task UI, uninstall keeping profile and reinstall ⇒ native target launches and retains task. Legacy AppImage/RPM/MSI are historical formats, not evidence for these targets; candidate EP:569–577 names target packages  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Linux x64 dpkg compared installed bytes of 82 files with exact immutable deb before GUI use. **Disposition:** Linux R1 observed; four other target installers → R6.
- 299 One in-process owner/AppData → installed app, hosted tab, discovered CLI/MCP [src-tauri/src/shell.rs, docs/setup.md]  
  **Existing check:** crates/junban-mcp/tests/mcp_stdio.rs # desktop_owner_and_discovered_mcp_share_mutations_at_the_same_revision; scripts/desktop-package/smoke.py # run_smoke  
  **Manual check:** Create browser task, edit same UUID by CLI, read via MCP, complete in installed UI, observe browser and restart ⇒ same task/revision, one profile lock/server. R2 must establish joined journey  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Installed WebKitGTK and CLI preserved the moved Board UUID and destinations across Quit/reopen. A second real installed owner served one task to CLI and the official scoped MCP SDK, and accepted the SDK edit before revocation. **Disposition:** R1 observed for these sessions; one joined four-surface workspace → R2.
- 300 Tray/close/explicit Quit → tray menu, title bar, focused Ctrl+Q/Cmd+Q [src-tauri/src/shell/{tray.rs,quit-key.js}, src/ui/desktop/DesktopWindowFrame.tsx]  
  **Existing check:** N # the desktop titlebar follows the theme and reads window state from named native controls (renderer only); `.github/workflows/desktop.yml` # Observe the installed Linux lifecycle  
  **Manual check:** Hide, read from hosted tab, reopen via tray, explicit Quit, restart; on trayless Linux close ⇒ hosting survives hide only, no invisible locked owner on quit. Empty drag region/no Quit label intentional EP:861  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Native Quit and restart preserved drag destinations; private-session helpers drained with exit 0 on grip/capture. Hide/tray/owner lifecycle beyond this → R2/R3. **Disposition:** R1 observed for Quit/restart, not full lifecycle.
- 301 Login/hidden startup → Settings→Hosted login option [src-tauri/src/shell/login.rs]  
  **Existing check:** same file # exact_hidden_command_roundtrips_and_disabled_registration_is_off; N # Windows startup policy reports disabled login with OS remediation  
  **Manual check:** Toggle/read OS registration, **log out/in**, verify no main window, open once and disable across next login ⇒ one hidden owner then no autorun. Simulated hidden command is not actual login  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** No real OS log-out/log-in occurred in the private display. **Disposition:** Pending owner session / R6; not simulated.
- 302 Global capture → native shortcut or `junban-desktop --quick-capture` [src/ui/desktop/{CaptureWindow.tsx,captureSubmission.ts}, src-tauri/src/shell/views.rs]  
  **Existing check:** N # capture before main replays lost tag and task receipts exactly once and keeps its draft and focus; # recovered capture text is not replayed and is cleared only after the user submits  
  **Manual check:** With main hidden and another app foreground, press registered key, enter task/tag, hide before reply, reopen/retry ⇒ centered focused window, retained draft on failure, exactly one task. Verify fallback on compositor without shortcut registration  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** The hidden main window remained hidden for two installed Quick Capture saves. Matched CLI readback verified the original timed recurrence and separate deadline/estimate after Quit, not the prior additional three-title probe. **Disposition:** R1 observed for the current two records; physical shortcut pending owner session.
- 303 Native reminders → Settings→Features/Hosted, OS notification [src-tauri/src/shell/notifications.rs, src/ui/hooks/useReminderDelivery.ts]  
  **Existing check:** `src-tauri/src/shell/notifications.rs` — `live_handle_survives_submission_and_saturation_until_close_expiry_or_quit`; `src/ui/hooks/useReminderDelivery.test.ts` — “acquires, claims, presents via toast fallback, and settles delivered”.  
  **Manual check:** Grant/deny on real OS; due while visible, hidden, asleep and fully quit; restart and inspect OS notification history ⇒ no alert when stopped, catch-up when running, no duplicate visible alert, fallback as configured. Accepted plugin call is not visible notification proof  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** In-app nudge rendered; no physical OS banner, suspend/resume or notification history witnessed. **Disposition:** Pending owner session / R6.
- 304 Same-server hosted controls → Desktop→Hosted [src/ui/desktop/DesktopHosted.tsx]  
  **Existing check:** N # the hosted browser retains host edits until an operator explicitly enables access; crates/junban-cli/tests/cli_wave2.rs # desktop_hosts_and_revision_are_shared_with_the_discovered_cli  
  **Manual check:** Stage exact MagicDNS name, enable; copy port-specific Serve command, verify browser write on desktop, disable, rotate ⇒ no second owner and no exposure to an unlisted host  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Installed desktop, CLI and MCP observed the same task. The independent native Hosted settings keyboard rows ran in all six configurations. No additional Hosts/revision process test was run here. **Disposition:** R1 observed for current installed sessions; host-policy changes → R2/R3.
- 305 Updater/recovery → Desktop→About/install consent [src/ui/desktop/DesktopAbout.tsx, scripts/desktop-package/update.py]  
  **Existing check:** scripts/desktop-package/update.py # test_preinstall, run_successor; scripts/desktop-package/test_install.py # test_download_does_not_consent_when_artifact_was_requested_early  
  **Manual check:** Private A→B feed: cancel offer, reject bad signature, approve valid offer, observe process relaunch, reopen task and run signed plugin ⇒ old binaries/data preserved on cancellation/error, new pair/data work after consent; ARM64 offer alone proves none of the latter  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** No update feed/install/relaunch exercised in R1. **Disposition:** R6: five-target private A→B/rejection/cancel/relaunch.
- 306 Package resources/no Node/sibling placement → installed executable and adjacent host [scripts/desktop-package/{scan,smoke}.py]  
  **Existing check:** scripts/desktop-package/test_scan.py # test_rejects_runtime_inside_disguised_nested_archives; # test_assets_must_match_fresh_production_tree_including_unlisted_files; smoke.py # test_sibling_denial  
  **Manual check:** Compare fresh assets to installed hashes, inspect process tree, weaken **disposable** sibling placement and repair ⇒ no Node/sql.js/retired sidecar, optional host refused under weak placement, core data/export preserved  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** All 82 dpkg-managed files matched; desktop and sibling plugin host ran a real signed timer. The independently installed CLI/MCP and both package binaries matched the candidate receipt SHA-256s. **Disposition:** R1 Linux payload and four binaries observed; five-target graph/repair → R6.
- Additional native backup/mic/window workflows [docs/frontend/VIEWS.md, docs/backend/VOICE.md] → native save/file picker, restart, mic consent, platform chrome [src/ui/desktop/{download.ts,microphone.ts,DesktopRestart.tsx,DesktopWindowFrame.tsx}]  
  **Existing check:** N # complete backup bytes are downloaded, picked, restored and reopened via the visible restart; src/ui/desktop/desktop-ui.test.tsx # opens an explicit desktop mic grant before capture, then stops the track and closes the grant  
  **Manual check:** Export twice to same basename; use OS picker/cancel, restore B and restart; deny/grant mic; drag/resize/maximize/restore/keyboard-close ⇒ no overwrite, no silent grant, real window state and visible workspace  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Window-only installed captures, visible capture inputs and real native Quit used; renderer titlebar keyboard/axe cases passed. **Disposition:** R3/R6 and pending owner session: picker, microphone, platform chrome.

## Posture/release — EP 310–316

- 310 No account/telemetry/mandatory cloud [README.md] → ordinary Today and offline bundled extensions [README.md, src/App.tsx, docs/plugins.md]  
  **Existing check:** E/lazy-network-phase-6.spec.ts # ordinary / initial load fetches no AI/voice/local-model chunks or model origins; R/tests_api.rs # normal_owner_startup_constructs_no_ai_or_speech_provider_client  
  **Manual check:** Block external network, connect to local owner, capture/plan/export and inspect destinations ⇒ core remains usable; no signup, analytics, provider or model contact. The named tests do not by themselves prove zero telemetry  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Production startup did not fetch AI/voice chunks or model origins; ordinary capture/organization did not require an account. Provider only contacted explicitly configured loopback fixture in chat witness. **Disposition:** R1 observed; comprehensive default-egress controls → R3.
- 311 Local-first/private paths [README.md, docs/guides/SECURITY.md] → profile defaults, discovery, local-only listener [docs/setup.md, docs/cli.md]  
  **Existing check:** R/tests_api.rs # runtime_metadata_is_private_contains_no_token_and_is_removed; crates/junban-cli/tests/discovery_session.rs # untrusted_profile_or_linked_metadata_never_falls_back_to_local_owner  
  **Manual check:** Inspect fresh disposable Unix mode/Windows ACL, second-user access, default bind and metadata after exit ⇒ only intended owner, no bearer in public output, private data intact  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Private dpkg prefixes were mode 0700, scratch used disposable profiles, and no physical display was accessed. No general OS ACL assertion. **Disposition:** R3/R6: profile permissions and cleanup across targets.
- 312 Keyboard-only acceptance [docs/guides/ACCESSIBILITY.md] → full screen set, including every Settings category and overlays [src/ui/app/AppLayout.tsx, S/SettingsDialog.tsx]  
  **Existing check:** E/axe.spec.ts # keyboard: navigation and skip focus main; the next control keeps its visible focus; # a11y: mobile drawer traps focus, escapes, and restores menu trigger (P2-A11Y-001); E/axe-phase-6.spec.ts # a11y phase-6: call overlay End control is distinct and labelled  
  **Manual check:** Use keyboard and screen reader for connect→capture→edit→plan→backup, plugin consent/cancel and chat Stop; compare approved legacy screens incl. light/dark Today, Details, Board, Calendar, Matrix, Stats, Hosted ⇒ meaningful focus/announcements, operable without pointer; separate visual fixture from real action  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** All 246 hosted and 264 installed combinations were observed; cold palette, saved bindings, six planning dialog checks and supplemental Provider draft all passed. Native 5D→3D changed actual dates; permission focus was observed passively. Late nudge is qualified at 215. **Disposition:** Required R1 PASS. LOW OPEN late-toast clipping; physical assistive-device checks pending owner session.
- 313 Source/package docs/install/uninstall [README.md, install.sh, uninstall.sh, docs/guides/SETUP.md] → source build instructions, hosted server and native packages [README.md, docs/{setup,cli,mcp}.md]  
  **Existing check:** none for fresh contributor following each OS guide  
  **Manual check:** From clean Linux/macOS/Windows follow only guide: build/start, locate private profile, stop/start, remove app without deleting data. Legacy Linux `install.sh --web/--desktop`, `junban-web status/token`, separate CLI tarball had end-user install flows; candidate documents manual build/start, not equivalent managed Linux setup/uninstall. Do not reintroduce shipped Node or advertise old packages  
  **Baseline disposition:** G8/R5.
  **Observed (`2b603c7a80`):** Linux private installation verified package ownership; not a clean contributor trial or three-OS managed uninstall test. **Disposition:** R5/R6: docs/install/uninstall without data loss.
- 314 Checksums/SBOM/provenance [README.md, docs/guides/RELEASES.md] → PR-only package evidence [`.github/workflows/desktop.yml:90–end`, scripts/desktop-package/scan.py]  
  **Existing check:** scripts/desktop-package/test_scan.py # test_assets_must_match_fresh_production_tree_including_unlisted_files (assets only); none for complete R6 evidence  
  **Manual check:** Independently hash all five RC packages and binaries, resolve SPDX components and provenance to exact source/lock/toolchain/workflow; record verification ⇒ reproducible candidate evidence, unsigned provenance labeled; current workflow uploads only evidence JSON/selected PNGs  
  **Baseline disposition:** G, R6.
  **Observed (`2b603c7a80`):** Exact Linux build, installer, binaries, renderer manifests and report digests retained; no signed attestation. **Disposition:** R6: five-target SPDX/provenance and hashes.
- 315 Signing truth [README.md §Trust and OS signing] → README, About and setup [README.md, docs/setup.md, src/ui/desktop/DesktopAbout.tsx]  
  **Existing check:** scripts/desktop-package/test_feed.py # test_overlay_is_loopback_only_and_requires_signed_version (updater fixture only)  
  **Manual check:** Compare installation warning/docs with actual macOS/Windows signing state and updater configuration ⇒ no Developer ID/notarization/Authenticode claim, no production update endpoint/key, no bypass advice; updater signature distinct  
  **Baseline disposition:** M.
  **Observed (`2b603c7a80`):** Package not published and no updater key or OS signing ceremony used in R1. **Disposition:** R5/R6: accurate per-target signing and installation truth.
- 316 Fresh history [README.md §§Get Junban/Upgrading from v1.0.19] → workspace/package version and candidate docs [Cargo.toml, src-tauri/tauri.conf.json, README.md]  
  **Existing check:** none for fresh-history release acceptance  
  **Manual check:** Inspect package version, changelog/download references and update lineage without creating tag ⇒ `0.1.x`, no v2 packages/keys reused, no promise to migrate old DB or verify old backup. Old updater lineage, old byte/command/MCP compatibility and actual publication intentionally excluded, EP:39–50,70–78,867. No native mobile app, paid sync, collaboration or unshipped calendar OAuth belongs on RC fix list  
  **Baseline disposition:** D for legacy lineage; M for candidate version/provenance.
  **Observed (`2b603c7a80`):** Installed Junban version 0.1.0 matched private package; no release or new lineage was created. **Disposition:** R1 version observed; R6 provenance and owner-only release decision.
