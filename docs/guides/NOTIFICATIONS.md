# Reminder Notification Delivery

Junban reminders are durable while Junban is running. Reminder intent stays on the task; the backend materializes one occurrence per task and scheduled time, elects one delivery owner, and records claimed, delivered, failed, suppressed, or cancelled outcomes without renderer-side clearing.

## Channel matrix

This is the initial support matrix; platform-specific banner appearance remains controlled by each OS/browser.

| Runtime / state | System channel (`notif_browser`) | Toast (`notif_toast`) | Sound settings | Catch-up behavior |
| --- | --- | --- | --- | --- |
| Packaged Tauri, window visible | Native immediate desktop notification | Accessible in-app alert with **View** action | `sound_enabled`, `sound_reminder`, and volume | Startup, 30-second native heartbeat, visibility/online resume, fallback check |
| Packaged Tauri, closed to tray | Native immediate desktop notification | Shown when the webview can render it | Same as above | Rust-owned 30-second heartbeat continues while hidden |
| Packaged Tauri after sleep | Same, if available | Same | Same | Next native heartbeat claims all due occurrences in the bounded batch |
| Packaged Tauri after full Quit | None while the process is stopped | None | None | Startup claims overdue occurrences |
| Browser page visible | Web Notification API when permission is granted | Accessible in-app alert with **View** action | Same settings | Startup, 30-second fallback check, visibility and online resume |
| Browser page backgrounded | Browser-controlled and potentially delayed | Browser-controlled and potentially delayed | Browser-controlled | Timers may be throttled; visible/online resume catches up |
| Browser page closed | None | None | None | Reopening the page claims overdue occurrences |
| System permission denied/unavailable | Not attempted | Used when enabled | Used when enabled | Outcome is recorded through enabled fallbacks; no retry storm |
| Every channel disabled | Not attempted | Not attempted | Not attempted | Occurrence is explicitly delivered as `suppressed` |

## Native boundary and limitations

The main window can call only three custom native commands: query notification status, request the plugin permission, and deliver a bounded `{ occurrenceId, taskId, title }` Junban reminder. Rust fixes the notification heading and sends an immediate `NotificationExt` `show()` request. The renderer cannot supply an arbitrary body, icon, sound, filesystem path, schedule, or action.

The current official Tauri v2 desktop plugin implementation applies immediate title/body/icon/sound fields. Junban does **not** claim native scheduled delivery, notification buttons/actions, or activation routing. A native `accepted` result means the plugin accepted the immediate request; it does not prove the OS rendered a banner. Desktop permission status also cannot detect Focus, Do Not Disturb, notification-center policy, or other external suppression.

On Windows, install Junban before relying on native notifications. Development or portable executables may lack the app identity/Start-menu registration expected by Windows notification delivery.

## Durable owner workflow

- One client acquires a fixed 90-second global lease and renews it every 30 seconds.
- Startup, native heartbeat, visible/online resume, and a fallback interval request a bounded due claim. Duplicate signals coalesce and never overlap one client's checks. If a request loses its response after commit, the valid owner retry receives its still-active claimed rows first without another attempt increment, even when the retry carries a new transport idempotency key.
- A lost or locally expired lease stops new claims. Unmount releases best effort, but backend expiry is authoritative after crashes, sleep, network loss, or abrupt process termination.
- Each mutation carries a stable identity for that logical action through fetch and packaged direct-service adapters.
- Before a channel runs, the worker fetches the current task and rejects an edited, cleared, completed, cancelled, deleted, or otherwise stale occurrence through the backend failure transition. Backend completion conditionally clears only the still-matching reminder timestamp.
- Channel exceptions use backend bounded exponential retry. Permission denial or capability unavailability uses enabled fallbacks instead. Diagnostics contain runtime/status categories and counts, never task titles or reminder identifiers.
- Normal retries and concurrent clients cannot reclaim a live claim. Cancelled exact task/time rows can be reset to pending when that same intent is restored; delivered exact rows remain terminal and prevent redelivery. Terminal rows not needed for current intent are audit-only and are retained for at most 90 days, newest-first within 2,000 rows and 2 MiB; active and current-intent rows are exempt from compaction. As with any OS/browser notification API, an abrupt process crash after the external channel accepts a banner but before Junban persists the delivered acknowledgement leaves a narrow at-least-once recovery window; the external channel and local database do not share a transaction.

## User controls

- **System notifications** preserve the existing `notif_browser` key. Tauri uses Rust native delivery; web uses the Web Notification API.
- **In-app toast notifications** use `notif_toast` and include an accessible **View** task action.
- Reminder sound follows the existing global sound toggle, reminder sound toggle, and volume.
- Persisted notification booleans and default offset values are allowlisted; malformed values fall back to safe defaults.

Lease duration, renewal timing, claim size, and retry delays are runtime policy, not user settings.
