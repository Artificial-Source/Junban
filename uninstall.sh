#!/usr/bin/env bash
set -euo pipefail

# Removes files installed by ./install.sh. User data is intentionally preserved.

DRY_RUN=false

if [[ "${1:-}" == "--dry-run" || "${1:-}" == "-n" ]]; then
    DRY_RUN=true
elif [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
    cat <<EOF
Junban source uninstall

Usage:
  ./uninstall.sh [--dry-run]

Removes:
  ~/.local/bin/junban
  ~/.local/bin/junban-web
  ~/.local/share/applications/junban.desktop
  ~/.local/share/icons/hicolor/128x128/apps/junban.png

Preserved by default:
  ${XDG_CONFIG_HOME:-$HOME/.config}/junban/source-web.json
  ${XDG_DATA_HOME:-$HOME/.local/share}/junban/source-web/

After stopping junban-web, remove both preserved paths manually only if you
intentionally want to delete the source-web token, settings, and task data.
EOF
    exit 0
elif [[ $# -gt 0 ]]; then
    echo "Unknown option: $1" >&2
    echo "Run './uninstall.sh --help' for usage." >&2
    exit 1
fi

remove_path() {
    local path="$1"
    if [[ -e "$path" || -L "$path" ]]; then
        if [[ "$DRY_RUN" == "true" ]]; then
            echo "[dry-run] Would remove $path"
        else
            rm -f "$path"
            echo "Removed $path"
        fi
    fi
}

remove_path "$HOME/.local/bin/junban"
remove_path "$HOME/.local/bin/junban-web"
remove_path "$HOME/.local/share/applications/junban.desktop"
remove_path "$HOME/.local/share/icons/hicolor/128x128/apps/junban.png"

if [[ "$DRY_RUN" != "true" ]] && command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$HOME/.local/share/applications" >/dev/null 2>&1 || true
fi

if [[ "$DRY_RUN" != "true" && -d "$HOME/.local/share/icons/hicolor" ]] && command -v gtk-update-icon-cache >/dev/null 2>&1; then
    gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

SOURCE_WEB_CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}/junban/source-web.json"
SOURCE_WEB_DATA="${XDG_DATA_HOME:-$HOME/.local/share}/junban/source-web"

if [[ "$DRY_RUN" == "true" ]]; then
    echo "Dry run complete. No source install files were removed. User data was not changed."
else
    echo "Junban source install files removed. User data was not changed."
fi
echo "Preserved source-web config: $SOURCE_WEB_CONFIG"
echo "Preserved source-web data:   $SOURCE_WEB_DATA"
