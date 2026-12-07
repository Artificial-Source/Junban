# Back up or restore your workspace

## Keep a complete copy

1. Open **Settings → Data → Create backup**.
2. Find the finished `.junban-backup` file. Desktop reports the name in Downloads. In a browser, check the downloads list: **Download started** doesn't mean the file finished.
3. Move a copy somewhere private, preferably to another device or encrypted drive. It can contain task notes, chat and plugin data. It excludes access tokens, provider keys, diagnostics and plugin packages. Keep any external `.jbp` files separately.
4. Choose **Check a backup…**, select the file and wait for **Backup checked**. This checks it against the version running now, without replacing anything or restarting. If another transfer is busy, wait. Use the desktop or normal owner connection, not an assistant credential.

## Restore a complete copy

**Restore replaces the destination workspace. It does not merge tasks.** First make and check a backup of the destination. To practice without touching your tasks, use the separate workspace below.

1. In **Settings → Data**, choose **Restore a backup…** and select your file.
2. Review its name. Cancel if it isn't the right one. Choose **Replace tasks and settings** only if you mean to replace this workspace.
3. Choose **Restart Junban** on desktop. If using the browser, restart its server with the same data directory and reconnect. Check for a task you recognize. If the outcome is unclear, restart and inspect the workspace rather than submitting the restore again.
4. Reconfigure AI credentials if needed. Review restored plugins and their packages before enabling them.

**Practice from source:** use the server built in [setup](setup.md#run-the-hosted-server). Choose an unused port and a new, empty private folder outside your checkout, then replace the example path:

```sh
./target/release/junban-server --bind 127.0.0.1:4220 --data-dir /absolute/private/practice --web-dir ./dist
```

Connect to **4220** with the **practice folder's** token. Add a task called `Only in practice`. Restore your backup in this window, then restart this test server. Find a backed-up task and verify that `Only in practice` is gone. Your original workspace should be unchanged.

**If Junban opens in recovery:** preserve the original folder. Choose a complete backup in the recovery screen, enter this profile's operator token if the hosted form asks, confirm replacement, then restore and restart. Don't submit a SQLite database or task export. Without a compatible backup, stop and get help before changing the originals.

**To move just your tasks:** use task export (JSON, CSV or Markdown), not restore. Preview an import, review its drafts and warnings, then apply it. Supported Todoist JSON can also be previewed. A task export isn't a complete backup.
