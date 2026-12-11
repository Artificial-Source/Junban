# Install and open Junban

## Open a desktop package

There is no public installer or production update feed for this version. If the maintainer gave you a test package, check its SHA-256 against the value they supplied separately for that exact build. A checksum is not a publisher signature. If you cannot confirm where the file came from, stop.

To check the file, open a terminal in the folder containing it. Replace `"FILE"` with the exact filename (keep the quotes). On Linux run `sha256sum "FILE"`; on Mac run `shasum -a 256 "FILE"`; in Windows PowerShell run `Get-FileHash "FILE" -Algorithm SHA256`. Compare the full hash, not just its beginning.

| Computer                           | Package                         | What to do                                                                                                                                                 |
| ---------------------------------- | ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Debian or Ubuntu, Intel/AMD 64-bit | amd64 `.deb`                    | Open it in your package installer, allow the required system libraries, then open Junban from Applications.                                                |
| Mac, Intel or Apple silicon        | `.dmg` for your processor       | Check **About This Mac**. Open the matching image, drag Junban to Applications, eject the image, then open Junban from Applications.                       |
| Windows, x64 or ARM64              | setup `.exe` for your processor | Check **Settings → System → About → System type**. Install for your account, then open Junban from Start. The Microsoft Edge WebView2 Runtime is required. |

These builds are unsigned: no Windows publisher signature or Apple notarization. Don't turn off operating-system protections to get past a warning. Ask the maintainer for help or build from reviewed source. You don't need Node, Rust or an AI key to run a desktop package.

**Try it:** in Today, type `Call the library` and press Enter. Look for **Task added** and your new task. See [Plan your first day](user-guide.md).

Closing the window usually leaves Junban in the tray. Choose **Show Junban** to reopen it. **Quit Junban** or **Ctrl+Q** (**Cmd+Q** on Mac) stops Junban, including hosted access. On Linux without a working tray, Close quits. If a plugin reports unsafe installation permissions, quit and reinstall the intact package somewhere only you or the administrator can change. Don't loosen folder permissions.

## Install a managed browser workspace on Linux

Use this if you want a `junban-web` start/stop command and a `junban` terminal command. It needs Linux with `/usr/bin/python3` (3.9+) and a working systemd user session (254+). Run as **your normal login user**, not with `sudo`. Quit the desktop app first: both use the same default profile.

1. Start in the reviewed checkout. Use matching local files from that build: `junban-server`, `junban-plugin-host` and `junban` in `target/release`, and the built web files in `dist`. If building them yourself, use the [build tools](../CONTRIBUTING.md#development-requirements), `pnpm install --frozen-lockfile`, `pnpm build`, and `cargo build --locked --release -p junban-server -p junban-plugin-host -p junban-cli --bin junban-server --bin junban-plugin-host --bin junban`.
2. Install and start:

   ```sh
   ./scripts/linux-install/install.sh --web target/release dist
   export PATH="$HOME/.local/bin:$PATH"
   junban-web start
   junban-web status
   junban status
   ```

   Use the loopback address reported by the launcher. If port 4219 is busy, `junban-web start --bind 127.0.0.1:0` chooses a free loopback port. Open the reported address in your browser and add `#access_token=TOKEN` in the address bar, replacing `TOKEN` with the contents of **this profile's** private `access-token` file. Don't share this link.

3. Add a task, then run `junban-web stop`. Run `junban-web start` again (with the same options) and check that your task is still there. The profile is `$XDG_DATA_HOME/junban` or `~/.local/share/junban`, **not** the checkout's `./data`. The terminal can find this profile without `--data-dir`.

**Upgrade or remove:** [back up](backup-restore.md) first and run `junban-web stop`. To upgrade, repeat the install command with the new matching inputs under the same account and data location; then start again. To remove the program and keep the tasks, run `./scripts/linux-install/uninstall.sh --web` from the matching checkout. Installed files live in `~/.local/lib/junban-web`, with commands in `~/.local/bin`. If a command already exists or an install folder is unsafe, don't overwrite it or relax permissions.

**Prefer the Linux desktop?** From the reviewed checkout use `./scripts/linux-install/install.sh --desktop ./Junban_0.1.0_amd64.deb`, substituting the real local package filename. This uses the system package manager. Open Junban from Applications. Quit, then use `./scripts/linux-install/uninstall.sh --desktop` to remove the app, not your profile.

## Run the hosted server

Use this if you want to run Junban in a browser from source. Start in the root of the matching, reviewed checkout supplied by the maintainer. Install the [build tools](../CONTRIBUTING.md#development-requirements) first.

```sh
pnpm install --frozen-lockfile
pnpm build
cargo build --locked --release -p junban-server --bin junban-server
./target/release/junban-server --data-dir ./data --web-dir ./dist
```

On Windows, use `.\target\release\junban-server.exe`. For optional plugins, also build `cargo build --locked --release -p junban-plugin-host --bin junban-plugin-host` from the same checkout. Leave the two programs together in a folder only you or the administrator can change.

1. Open `data/access-token` privately. In **your browser's address bar only**, replace `TOKEN` in `http://127.0.0.1:4219/#access_token=TOKEN` with that file's contents. The browser removes the fragment once connected.
2. Add a task. Stop the server with **Ctrl+C** and restart with the same command. Your task should still be there.
3. Keep `data` private and separate from `dist` (the public web files). Never paste the connection link into a command, query string, screenshot, chat or issue. For an assistant, [issue a separate read-only credential](mcp.md).

The relative paths above assume you restart in the same checkout. To keep data elsewhere, use an absolute private folder for `--data-dir` from the start and use that same folder for the [CLI](cli.md). Don't put a profile or backup in version control.

## Use over Tailnet

To see the **same tasks** on a phone or another computer, both devices must be on your authorized Tailnet. The computer running Junban must stay on.

1. Check `tailscale serve status` for existing services. Don't replace someone else's route. Find the host computer's full MagicDNS name in `tailscale status`.
2. **Desktop:** in **Settings → Hosted**, enter that exact hostname (no scheme, port or wildcard), apply it, and turn on hosted web access. Run the displayed Tailscale Serve command yourself. If the preferred port is busy, free it and restart Junban first.
3. **Hosted from source instead:** stop the first server. Restart it with its original directories and the exact name, replacing the example below:

   ```sh
   ./target/release/junban-server --data-dir ./data --web-dir ./dist --host your-machine.your-tailnet.ts.net
   ```

   In another terminal run `tailscale serve --bg http://127.0.0.1:4219`. Leave Junban on loopback. Do not use Funnel, which is public.

4. On the other device open the private HTTPS address shown by Serve. Add `#access_token=TOKEN` in that browser, using the owner's token (**Copy token** in desktop Settings → Hosted). Treat it like a password.

When done, append `off` to the **same** Serve command you used, keeping its flags; see [Tailscale's instructions](https://tailscale.com/docs/reference/tailscale-cli/serve#disable-tailscale-serve). Check status again. Turn off hosted access in desktop Settings, or restart the source server without `--host`. A desktop setting cannot remove a host supplied at startup.

## Find your data, upgrade or uninstall

On desktop, **Settings → Hosted → Database** shows the actual location. The normal profile folders are:

- Linux: `$XDG_DATA_HOME/junban`, or `~/.local/share/junban`.
- Mac: `~/Library/Application Support/Junban`.
- Windows: `%LOCALAPPDATA%\ArtificialSource\Junban`.

The source example uses `./data` instead. An unexpectedly empty workspace often means a different folder. Do not start two copies on the same data or delete a lock to get around a busy error.

If desktop startup offers **Retry**, fix the reported problem and try again in the same process. If it offers **Restart Junban** instead, Junban cannot safely reuse the current session. Restart closes the old windows and opens a fresh copy with the same data; **Quit** closes Junban without reopening it. If the windows still cannot close, Junban reports the problem and keeps the current workspace open.

Before upgrading or uninstalling, [make and check a complete backup](backup-restore.md), put it somewhere private outside the installation, and **Quit Junban**. Remove the desktop app with your Linux package manager, Mac Applications → Trash, or Windows Settings → Apps → Installed apps. Keep your user data. If removing a source checkout, first move your stopped profile out of it. Reopen with a compatible version and the same profile. Don't downgrade a live database in place.

If an upgrade fails, preserve the original and the error's backup path. Junban saves a verified SQLite copy in `backups/pre-migration/` before a schema change; that file is **not** a `.junban-backup`. If backup reports a dependency cycle, keep the `pre-relation-repair-*.sqlite3` original. Inspect `list_relations` and choose the specific edge to remove with `remove_relation`; do not delete the tasks.
