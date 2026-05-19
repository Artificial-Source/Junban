# How to install Junban

Use this page when you want to get Junban installed for local use.

## What you get

- A local web app you can run from source (`pnpm dev` / `pnpm dev:full`)
- Optional desktop app workflow with Tauri (`pnpm tauri:dev`, `pnpm tauri:build`)
- Source-run CLI and MCP entrypoints (`pnpm cli`, `pnpm mcp`)
- A separately packaged user CLI command, `junban`, from the GitHub release CLI tarball

## Install options

### Option A: Use published desktop installer (fastest for use)

If you just want to run the app and not modify source, use the release page:

- [GitHub Releases](https://github.com/Artificial-Source/Junban/releases/latest)

Current automated release assets include `.deb` and `.AppImage` desktop packages for Linux, updater metadata (`latest.json`), and the `junban-cli.tgz` CLI package tarball. Windows and macOS desktop installers are not produced by the current release workflow yet; use source/Tauri builds on those platforms until dedicated packaging jobs are added.

On Linux, run the installer helper to fetch the latest release and choose the right asset for your distro:

```bash
curl -fsSL https://raw.githubusercontent.com/Artificial-Source/Junban/main/scripts/install-linux.sh | sh
```

The helper prints the detected distro, architecture, and selected install path. It installs the `.deb` on Debian/Ubuntu systems and installs the portable AppImage under `~/Applications` elsewhere. It also refreshes the Junban launcher entry so the app menu shows one `Junban` result. The `.deb` path explains and asks before using `sudo` because `apt-get` installs a system package. Use the AppImage path for an install under your home directory without `sudo`. When an interactive terminal is available, the helper also asks whether to install the optional CLI tools.

If you want to choose the install type yourself:

```bash
curl -fsSL https://raw.githubusercontent.com/Artificial-Source/Junban/main/scripts/install-linux.sh | sh -s -- --choose
```

You can force either path with an explicit argument:

```bash
curl -fsSL https://raw.githubusercontent.com/Artificial-Source/Junban/main/scripts/install-linux.sh | sh -s -- --deb
# or:
curl -fsSL https://raw.githubusercontent.com/Artificial-Source/Junban/main/scripts/install-linux.sh | sh -s -- --appimage
```

To install the desktop app and `junban` CLI tools in one run, pass `--with-cli`:

```bash
curl -fsSL https://raw.githubusercontent.com/Artificial-Source/Junban/main/scripts/install-linux.sh | sh -s -- --with-cli
```

The CLI tools option installs the `junban-cli.tgz` GitHub Release asset with `pnpm dlx`, so it requires Node 22+ and npm. Non-interactive runs skip the CLI prompt unless you pass `--with-cli` or set `JUNBAN_INSTALL_CLI=1`; pass `--no-cli` or set `JUNBAN_INSTALL_CLI=0` to suppress the prompt.

### Option B: Run from source (developer and power-user path)

1. Install prerequisites from [Local Development Setup](../guides/SETUP.md).
2. Clone and install:

   ```bash
   git clone https://github.com/Artificial-Source/Junban.git
   cd Junban
   pnpm install
   ```

3. If you want a local config file for frontend-side defaults, copy the example environment file:

   ```bash
   cp .env.example .env
   ```

   The current Node entrypoints still read `process.env` directly, so non-default values for `pnpm db:migrate`, `pnpm server`, `pnpm cli`, and `pnpm mcp` should be exported in your shell or passed inline.

4. Prepare the default SQLite development database:

   ```bash
   mkdir -p data/dev
   pnpm db:migrate
   ```

5. Start either:
   - Web only: `pnpm dev`
   - Full stack (UI + standalone API): `pnpm dev:full`

   (See [How to run Junban locally](run-locally.md).)

### Option C: Install the CLI only

Desktop packages do not add `junban` to your shell `PATH` by themselves. On Linux, the helper can install the CLI tools alongside the desktop app when you pass `--with-cli` or answer yes to the prompt. You can also install the standalone user CLI from the GitHub release package tarball with:

```bash
pnpm dlx https://github.com/Artificial-Source/Junban/releases/latest/download/junban-cli.tgz
junban --help
```

This uses the `npm` command as the installer, but it does not require an npm account or a package published to the npm registry. It requires Node 22+ on the target machine.

If the package is later published to the npm registry, the shorter install also works:

```bash
pnpm dlx asf-junban
```

The CLI uses the Node environment defaults unless you pass overrides such as `DB_PATH`, `STORAGE_MODE`, or `MARKDOWN_PATH`. To use the same SQLite database as a packaged desktop app, open `Settings -> Data -> Storage` in the app, copy the database path, and run:

```bash
DB_PATH="/path/from/settings/junban.db" junban list
```

MCP setup is separate from CLI installation. Use `pnpm mcp` from a source checkout for the current MCP workflow.

## Optional desktop prerequisites

Install these only if you want `pnpm tauri:dev` or `pnpm tauri:build`:

- Rust (stable)
- Tauri CLI 2.x

When installed, you can use the desktop scripts listed in `package.json` and referenced in [Local Development Setup](../guides/SETUP.md).

## Notes

- The install path is project-local. Source-run data is isolated under `data/dev` via default profile behavior.
- The data location for your packaged desktop install is managed by Tauri AppData, not this repository tree.
- In the app, Settings -> AI -> Agent Tools shows CLI setup, a short CLI-focused agent skill file, and a separate source-checkout MCP config.

## Upgrading an existing desktop install

- Packaged desktop builds now run through a bundled localhost Node sidecar backend.
- Normal upgrades still keep the same AppData SQLite database (`AppData/Junban/junban.db`), so you should not need export/import or manual schema steps just because of the desktop-backend shift.
- Source-run dev data under `data/dev/` remains separate from packaged AppData data.
- Existing desktop compatibility/grandfathering behavior for legacy built-in plugins is unchanged by this runtime change.

## If the packaged desktop app says the backend failed to start

1. Fully quit the app and launch it again.
2. Reinstall from the latest release if the app was partially updated or unpacked incorrectly.
3. Make sure local loopback traffic (`127.0.0.1` / `localhost`) is not being blocked by firewall or endpoint-security tooling.
4. Keep your AppData database in place unless you already have a backup and a separate reason to suspect database corruption.

## Next steps

- Configure storage, logging, and ports in [How to configure Junban](configure.md).
- Run your first workflow from [First-run tutorial](../tutorials/first-run.md).
