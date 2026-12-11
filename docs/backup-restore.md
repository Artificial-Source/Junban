# Back up or restore your workspace

## Keep a complete copy

1. Open **Settings → Data → Create backup**.
2. Find the finished `.junban-backup` file. Desktop reports the name in Downloads. In a browser, check the downloads list: **Download started** doesn't mean the file finished.
3. Move a copy somewhere private, preferably to another device or encrypted drive. It can contain task notes, chat and plugin data. It excludes access tokens, provider keys, diagnostics and plugin packages. Keep any external `.jbp` files separately.
4. Choose **Check a backup…**, select the file and wait for **Backup checked**. This checks it against the version running now, without replacing anything or restarting. If another transfer is busy, wait. Use the desktop or normal owner connection, not an assistant credential.

## Automatic daily backups

While Junban is running (the desktop app or the hosted server), it makes one complete backup on each day it runs and keeps the last 7 backups. That is the last 7 days only if Junban runs every day. They use the same format and checks as **Create backup**. Turn this off or on with **Settings → Data → Back up automatically every day**. It is on by default, and the row shows when the last one was made.

- **When:** about a minute after Junban starts if today has no backup yet, then once after each local midnight. A computer that was asleep or off catches up the next time Junban runs. Nothing runs during a restore, and a backup you start yourself waits for an automatic one already in progress.
- **Where:** `automatic-backups/automatic-YYYY-MM-DD.junban-backup` inside your [profile folder](setup.md#find-your-data-upgrade-or-uninstall), private like the database. The location can't be changed. Each file is written completely before it replaces anything, so an interruption never leaves a half-written backup, and the oldest day is removed only after the new one is safe.
- **Turning it off:** the copies already kept stay where they are, and you can still restore them, until you remove them with **Delete automatic backups…** (it asks first). Nothing else deletes them, so turning it off does not clear old task content. Turning backups back on makes a missing copy for today. If you delete backups while the switch stays on, Junban waits until the next local day to make another, even if you restart it.
- **If one fails:** Data shows a warning and the diagnostics list records why. Junban tries again every few hours and at the next start, and it skips a backup the disk has no room for instead of filling the disk. If another backup, export or restore keeps the slot busy for a whole day, that is reported too. A backup that is saved but whose old copy can't be removed is not a failure; it is logged.
- **Limits:** these copies sit on the same disk as your tasks, so they don't protect against losing or stealing the computer. Keep your own backup somewhere else as well. Deleted tasks stay in these copies until the backup holding them is rotated out (after 7 newer backups) or deleted, which can take longer than 7 days if Junban isn't run daily. The folder can use up to 7 times the size of your workspace. Like any backup, they exclude access tokens, provider keys, diagnostics and plugin packages.

Data checks each file’s length and format for compatibility; it doesn’t verify the database inside until you check or restore the backup. An incomplete file or a backup made for an older database version isn’t offered for restore. If it’s today’s file, Junban makes a replacement. An unreadable copy is unavailable for restore without hiding other dates. If Junban cannot read today’s file, it reports the error rather than replacing it. A linked automatic-backups folder is refused, not followed.

To restore one, open **Restore an automatic backup** under **Settings → Data → Restore**, choose a day and confirm. It follows the same steps as restoring a file below.

## Restore a complete copy

**Restore replaces the destination workspace. It does not merge tasks.** First make and check a backup of the destination. To practice without touching your tasks, use the separate workspace below.

1. In **Settings → Data**, choose **Restore a backup…** and select your file.
2. Review its name. Cancel if it isn't the right one. Choose **Replace tasks and settings** only if you mean to replace this workspace.
3. Choose **Restart Junban** on desktop. If using the browser, restart its server with the same data directory and reconnect. Check for a task you recognize. If the outcome is unclear, restart and inspect the workspace rather than submitting the restore again.
4. Reconfigure AI credentials if needed. Review restored plugins and their packages before enabling them.

If Junban says it is busy and the backup wasn’t applied, your current workspace is still open. Wait a moment and try the same file or automatic backup again; no restart is needed.

**Practice from source:** use the server built in [setup](setup.md#run-the-hosted-server). Choose an unused port and a new, empty private folder outside your checkout, then replace the example path:

```sh
./target/release/junban-server --bind 127.0.0.1:4220 --data-dir /absolute/private/practice --web-dir ./dist
```

Connect to **4220** with the **practice folder's** token. Add a task called `Only in practice`. Restore your backup in this window, then restart this test server. Find a backed-up task and verify that `Only in practice` is gone. Your original workspace should be unchanged.

**If Junban opens in recovery:** preserve the original folder. Choose a complete backup in the recovery screen, enter this profile's operator token if the hosted form asks, confirm replacement, then restore and restart. The most recent automatic backup in `automatic-backups/` is a good choice. Don't submit a SQLite database or task export. Without a compatible backup, stop and get help before changing the originals.

**To move just your tasks:** use task export (JSON, CSV or Markdown), not restore. Preview an import, review its drafts and warnings, then apply it. Supported Todoist JSON can also be previewed. A task export isn't a complete backup.
