# Dogfood Report: ASF Junban

| Field | Value |
|-------|-------|
| **Date** | 2026-07-19 |
| **App URL** | http://127.0.0.1:4175 |
| **Session** | junban-dogfood |
| **Scope** | Exploratory browser dogfooding of core task workflows, persistence, navigation, responsive UI, console, and network behavior |

## Remediation status

All five findings were fixed and passed a focused browser retest on 2026-07-19. See [`../20260719-152358-retest/report.md`](../20260719-152358-retest/report.md) for the verification evidence. During that retest, the onboarding handoff was additionally tightened to focus the first required Server Connection control; no findings remain open.

## Summary

| Severity | Count |
|----------|-------|
| Critical | 0 |
| High | 2 |
| Medium | 3 |
| Low | 0 |
| **Total** | **5** |

## Coverage

The session exercised onboarding, authenticated Vite-inline APIs, task creation and NLP parsing, editing, descriptions, comments, tags, reminders, recurrence, subtasks, completion, deletion, undo/redo, projects, sections, search, Today, Upcoming, Filters & Labels, Stats, Matrix, Calendar, unconfigured AI behavior, desktop/mobile layouts, theme persistence, browser reloads, and a full server restart against an isolated SQLite database.

Successful observations included persistence across reload and process restart, project/task creation, search, responsive 320px layouts without document overflow, production-like task navigation, and graceful unconfigured-AI messaging. Browser page errors and 5xx requests were absent during authenticated exploration; the material 400 reminder-owner failure is ISSUE-003.

## Issues

### ISSUE-001: API-protected first run traps users in an onboarding retry loop

| Field | Value |
|-------|-------|
| **Severity** | high |
| **Category** | functional / ux |
| **URL** | http://127.0.0.1:4175/#/inbox |
| **Repro Video** | videos/issue-001-repro.webm |

**Description**

When the development server requires an API token and a fresh browser has not configured it, onboarding loads with an authorization recovery alert. Completing onboarding and selecting **Start using Junban** fails with `Unauthorized`. **Retry setup** returns to the first onboarding screen, but Settings remains outside the modal and cannot be reached to enter the token. Repeating onboarding therefore returns to the same failure, creating a first-run retry loop with no in-app recovery path.

**Repro Steps**

1. Launch Junban with `API_TOKEN` enabled in a fresh browser session, complete onboarding, and select **Start using Junban**; the final step changes to **Retry setup**.
   ![Step 1](screenshots/issue-001-step-1.png)

2. Select **Retry setup**.
   ![Step 2](screenshots/issue-001-step-2.png)

3. **Observe:** the app returns to **Welcome to Junban**, still shows the unauthorized settings alert, and still provides no route to Settings for token configuration. Repeating onboarding leads back to the same failure.
   ![Result](screenshots/issue-001-result.png)

---

### ISSUE-002: Marking a completed recurring task incomplete leaves the generated occurrence behind

| Field | Value |
|-------|-------|
| **Severity** | medium |
| **Category** | functional |
| **URL** | http://127.0.0.1:4175/#/inbox |
| **Repro Video** | videos/issue-002-repro-confirmed.webm |

**Description**

Completing a daily recurring task correctly creates the next occurrence. Selecting **Mark task incomplete** on the completed source restores the source task to pending but does not remove the occurrence created by that completion. The Inbox then contains two pending copies on consecutive dates. The duplicated state persists after reload, so users must identify and delete the generated occurrence manually.

**Repro Steps**

1. Create a task due tomorrow, set recurrence to **Daily**, and observe one pending task.
   ![Step 1](screenshots/issue-002-confirmed-step-1.png)

2. Complete it. Junban creates the next daily occurrence and retains the completed source.
   ![Step 2](screenshots/issue-002-confirmed-step-2.png)

3. Select **Mark task incomplete** on the completed source.

4. **Observe:** both the restored source and generated next occurrence are pending, producing duplicate recurring tasks on consecutive dates. The state persists after reload.
   ![Result](screenshots/issue-002-confirmed-result.png)

---

### ISSUE-003: Browser reminder ownership is rejected by the server's structured idempotency-key validation

| Field | Value |
|-------|-------|
| **Severity** | high |
| **Category** | functional / console |
| **URL** | http://127.0.0.1:4175/ |
| **Repro Video** | N/A |

**Description**

On every authenticated page load, the browser attempts `POST /api/reminders/owner/acquire` with an idempotency key shaped like `ui-reminder:<owner>:acquire:<sequence>`. The server rejects it with HTTP 400: `Idempotency-Key must be a valid Junban versioned operation identity`. The browser therefore cannot acquire reminder-delivery ownership, so scheduled reminder delivery cannot start on this supported source/web path. No visible recovery message explains the failure.

Redacted request/response evidence: [`network/issue-003-reminder-owner-acquire.json`](network/issue-003-reminder-owner-acquire.json)

**Repro Steps**

1. Open an authenticated Junban browser session and reload any app view.
   ![Page load](screenshots/issue-003-reminder-owner-failure.png)

2. Inspect browser network activity for `/api/reminders/owner/acquire`.

3. **Observe:** the request uses the legacy `ui-reminder:...` key shape and receives HTTP 400 with `VALIDATION_ERROR`, preventing reminder-owner acquisition.

---

### ISSUE-004: Plan My Day modal has no dialog semantics or focus containment

| Field | Value |
|-------|-------|
| **Severity** | medium |
| **Category** | accessibility / ux |
| **URL** | http://127.0.0.1:4175/#/today |
| **Repro Video** | videos/issue-004-repro.webm |

**Description**

**Plan My Day** displays a visually modal planning wizard, but the overlay exposes neither `role="dialog"` nor `aria-modal="true"`. Focus remains on the background **Plan My Day** button after opening. `Shift+Tab` moves focus to the background **Settings** button, and `Escape` does not close the wizard. Screen-reader and keyboard users therefore receive no modal announcement and can navigate the obscured application behind it instead of being placed within a contained focus scope.

Focus evidence: [`accessibility/issue-004-focus-after-open.json`](accessibility/issue-004-focus-after-open.json) and [`accessibility/issue-004-focus-after-shift-tab.json`](accessibility/issue-004-focus-after-shift-tab.json)

**Repro Steps**

1. Open **Today**, select **Plan My Day**, and observe the **Review Overdue** overlay.
   ![Step 1](screenshots/issue-004-step-1.png)

2. Press `Shift+Tab`. Focus moves to the obscured background **Settings** button rather than staying in the wizard.
   ![Step 2](screenshots/issue-004-step-2.png)

3. Press `Escape`.

4. **Observe:** the overlay remains open, the accessibility tree has no dialog node, and all background controls remain exposed.
   ![Result](screenshots/issue-004-result.png)

---

### ISSUE-005: Calendar task completion controls are unnamed nested buttons

| Field | Value |
|-------|-------|
| **Severity** | medium |
| **Category** | accessibility |
| **URL** | http://127.0.0.1:4175/#/plugin-view/calendar%3Acalendar |
| **Repro Video** | N/A |

**Description**

In Calendar week view, each task card is exposed as a named button (for example, **Water balcony plants**) containing a second completion button with no accessible name. The accessibility tree reports the completion controls only as `button`, and nesting one interactive button inside another creates ambiguous keyboard and screen-reader behavior. A non-visual user cannot determine that the unnamed control completes the task or which task it belongs to.

**Repro Steps**

1. Create scheduled tasks and open **Calendar** in Week view.

2. Inspect the task cards with a screen reader or accessibility tree.

3. **Observe:** every named task button contains an additional unnamed button corresponding to the visible completion checkbox.
   ![Calendar unnamed controls](screenshots/calendar-view.png)

---
