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

Linux Freedesktop notification servers may parse bodies as XML/Pango markup. Rust therefore applies length and control-character validation to the original title first, then escapes `&`, `<`, and `>` once at the native notification sink. Hyperlink, image, and entity-shaped task titles consequently render as literal user text instead of active markup. Quotes remain text because the title is never inserted into a markup attribute. Windows and macOS receive the validated original title without this Linux-specific transformation.

The current official Tauri v2 desktop plugin implementation applies immediate title/body/icon/sound fields. Junban does **not** claim native scheduled delivery, notification buttons/actions, or activation routing. A native `accepted` result means the plugin accepted the immediate request; it does not prove the OS rendered a banner. Desktop permission status also cannot detect Focus, Do Not Disturb, notification-center policy, or other external suppression.

On Windows, install Junban before relying on native notifications. Development or portable executables may lack the app identity/Start-menu registration expected by Windows notification delivery.

## Durable owner workflow

- Delivery does not acquire or claim until one complete persisted-settings hydration succeeds. Before every claim/delivery batch it fetches another persisted snapshot and uses exactly that validated snapshot for system, toast, sound, and volume decisions across the batch. This observes another client disabling a channel without relying on local React state. Local setting writes are serialized, refreshes refetch if a write races them, and stale hydration sequences cannot replace newer acknowledged state. If settings cannot load, the UI renders safe defaults but shows an accessible retry alert, records a diagnostic, and keeps owner processing paused; a successful refresh activates it.
- One client acquires a fixed 90-second global lease and renews it every 30 seconds. The client derives the TTL only from the server's `expiresAt - updatedAt` and charges both request-start wall elapsed time and active `performance.now()` elapsed time against it before accepting a response. Only the remaining relative budget is installed on both clocks; TTL exhaustion or backward wall movement invalidates local authority. A renewal response also cannot revive its prior local generation if that authority expired during the request, even when the backend legitimately renewed it; the worker fails closed and reacquires authoritatively. Junban never compares a server timestamp with the client wall clock, so frozen monotonic time during OS sleep cannot preserve ownership.
- Startup and a fallback interval request bounded work. Native heartbeat, visible/online resume, `pageshow`, and native shutdown cancellation first invalidate the local owner generation; the worker must authoritatively reacquire or renew before any later claim or channel effect. Duplicate signals coalesce and never overlap one client's checks. A claim whose response is lost retries with the same logical key; the valid owner also receives its still-active claimed rows first without another attempt increment, even if a process-local replay cache was lost.
- A lost or locally expired lease stops new claims and every awaited task/status/channel boundary rechecks mount, dual-clock validity, and owner generation before another external side effect. Unmount releases best effort, but backend expiry is authoritative after crashes, sleep, network loss, or abrupt process termination.
- Each mutation uses the canonical `junban-1.<base36-issued-at>.<21-character-URL-safe-nonce>` identity from `generateOperationIdentity()`; issued-at may be no more than five minutes ahead of the server clock. Hono, Vite, and direct adapters reject blank, duplicate/comma-coalesced, malformed/versioned, control-character, oversized, and future keys. Hono/Vite parse the bounded body and JSON before key policy, while direct mode validates operation input first. Header-policy failures use `Invalid Idempotency-Key header`; grammar/version/nonce/clock failures use `Idempotency-Key must be a valid Junban versioned operation identity`. Successful payloads are runtime-validated before they can change delivery state.
- Acquire and renew identities are retained across ambiguous retries: a lost request, rejected/transport-failure response, or malformed-2xx payload keeps the exact key and acknowledgement for replay. A received-but-locally-stale acquire/renew response settles that request and rotates its key, but withholds local authority until a fresh authoritative round trip succeeds.
- Before a channel runs, the worker fetches the current task and rejects an edited, cleared, completed, cancelled, deleted, or otherwise stale occurrence through the backend failure transition. Backend completion conditionally clears only the still-matching reminder timestamp.
- Enabled system, toast, and sound channels are isolated: one rejection never skips the others. Sound is awaited through the raw playback promise, so an AudioContext failure is not a sound success. If at least one channel accepts, only accepted channel names are acknowledged; if none accepts, the occurrence enters bounded retry. All-disabled remains the deliberate terminal `suppressed` outcome.
- Once any channel accepts, the process retains that occurrence and one stable delivered-acknowledgement identity in memory. An ambiguous acknowledgement retries only that acknowledgement: failed or already accepted channels never run again in the same process. Diagnostics contain runtime/status categories and counts, never task titles or reminder identifiers.
- Normal retries and concurrent clients cannot reclaim a live claim. Cancelled exact task/time rows can be reset to pending when that same intent is restored; delivered exact rows remain terminal and prevent redelivery. Terminal rows not needed for current intent are audit-only and are retained for at most 90 days, newest-first within 2,000 rows and 2 MiB; active and current-intent rows are exempt from compaction. As with any OS/browser notification API, an abrupt process crash after an external channel accepts but before Junban persists the delivered acknowledgement remains the narrow at-least-once recovery window; the external channel and local database do not share a transaction.

## User controls

- **System notifications** preserve the existing `notif_browser` key. Tauri uses Rust native delivery; web uses the Web Notification API.
- **In-app toast notifications** use `notif_toast` and include an accessible **View** task action.
- Reminder sound follows the existing global sound toggle, reminder sound toggle, and volume.
- Persisted notification booleans and default offset values are allowlisted; malformed values fall back to safe defaults.

Lease duration, renewal timing, claim size, and retry delays are runtime policy, not user settings.

## Native quit and restart

Packaged server fetch mode and Tauri development fetch mode dispatch the same joined renderer preparation event. The reminder worker pauses new triggers, drains any already-claimed delivery through its delivered/failed acknowledgement, and durably releases its owner lease while the active transport still accepts writes. Only after renderer joiners finish may packaged server drain, plugin unload, final storage durability, and native shutdown acknowledgement proceed. A release or acknowledgement failure cancels shutdown rather than leaving a false graceful-exit result.

If native completion is canceled or fails, direct runtime restoration finishes first. A joined cancellation event then resolves any ambiguous release before resuming the worker: it replays the same release identity until the backend response is unambiguous, and no reacquisition may begin while that outcome is unknown. After resolution it immediately refreshes settings and checks/reacquires with the same logical owner rather than waiting for the former 90-second lease to expire. A subsequent shutdown uses a fresh release identity, so replay of the old result cannot falsely acknowledge release of the new lease. Abrupt process termination cannot use this handshake and continues to rely on backend expiry.
