# Dogfood Retest Report: ASF Junban

| Field | Value |
|---|---|
| **Date** | 2026-07-19 |
| **App URL** | http://127.0.0.1:4175 |
| **Session** | junban-dogfood-retest |
| **Scope** | Focused browser retest of the five remediated findings plus a clean authenticated reload |

## Summary

| Result | Count |
|---|---:|
| Resolved original findings | 5 |
| New open findings | 0 |
| **Total checks** | **5** |

All five original findings are resolved. The first pass uncovered a narrower onboarding handoff issue—Settings initially focused **Close settings** instead of a connection control. That integration gap was fixed during the retest, covered by component tests, and verified again in the browser.

## Results

### ISSUE-001 — Protected first-run onboarding recovery: resolved

- A fresh protected session still fails closed before a token is configured.
- **Open Server Connection settings** opens the interactive Data tab without persisting onboarding completion.
- The repaired one-shot handoff focuses the native **Remote server** radio in a fresh local browser configuration; it does not silently select or persist a mode.
- After entering the server URL/token, saving, and reloading, the same browser completed onboarding successfully and reached the empty Inbox.
- Closing Settings continues to restore the still-uncompleted onboarding flow.

Evidence:

- [`screenshots/fixed-recovery-action.png`](screenshots/fixed-recovery-action.png)
- [`screenshots/fixed-server-connection-focus.png`](screenshots/fixed-server-connection-focus.png)
- [`screenshots/fixed-connection-saved.png`](screenshots/fixed-connection-saved.png)
- [`screenshots/fixed-onboarding-complete.png`](screenshots/fixed-onboarding-complete.png)

### ISSUE-002 — Recurring completion reversal: resolved

A daily recurring task was completed through the UI and immediately marked incomplete. The generated occurrence disappeared, the source returned to pending, and the backend contained exactly one matching task with no `recurrenceSourceId`.

Evidence:

- [`screenshots/recurring-before.png`](screenshots/recurring-before.png)
- [`screenshots/recurring-completed.png`](screenshots/recurring-completed.png)
- [`screenshots/recurring-reversed.png`](screenshots/recurring-reversed.png)

### ISSUE-003 — Reminder owner identity: resolved

On a clean authenticated reload, `POST /api/reminders/owner/acquire` returned HTTP 200. The previous repeated HTTP 400 structured-key rejection did not recur.

### ISSUE-004 — Plan My Day modal: resolved

The planning wizard is now a named `aria-modal` dialog. Initial focus moved inside it, `Shift+Tab` remained contained, Escape closed it and restored focus to **Plan My Day**, and the backdrop was portaled under `document.body`. Pointer hit-testing over the Sidebar resolved to the planning backdrop rather than a background control.

Evidence: [`screenshots/planning-modal-fixed.png`](screenshots/planning-modal-fixed.png)

### ISSUE-005 — Calendar completion controls: resolved

Calendar Week exposed separate native sibling buttons named **Complete task: Retest recurring reversal** and **Open task: Retest recurring reversal**. Neither button contained another button, and the completion target measured 24×24 CSS pixels.

Evidence: [`screenshots/calendar-fixed.png`](screenshots/calendar-fixed.png)

## Regression observations

- Protected onboarding completed after runtime credential configuration.
- The recurring task mutation and exact reversal persisted through API reads.
- A clean authenticated Calendar reload produced no page errors or application console errors.
- Every tracked API request on that clean reload returned HTTP 200, including reminder-owner acquisition.
- Automated browser validation also passed 35 smoke/accessibility tests and 20 focused planning/review/recurrence tests before this manual retest.
