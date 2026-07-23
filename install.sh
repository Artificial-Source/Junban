#!/usr/bin/env bash
set -euo pipefail

# ============================================================================
# Junban — Install from Source (Linux)
# ============================================================================
# Interactive Linux installer that lets you choose what to build and install.
#
# Components:
#   Desktop  — Tauri desktop app (Rust + React, needs pnpm + cargo)
#   Web      — Standalone web server (Node.js only, no Rust needed)
#
# Files installed (all in $HOME, no sudo for the app itself):
#   ~/.local/bin/junban                                    (verified AppImage)
#   ~/.local/bin/junban-web                                (source-web launcher)
#   ~/.config/junban/source-web.json                       (private web config)
#   ~/.local/share/junban/source-web/junban.db             (source-web data)
#   ~/.local/share/applications/junban.desktop             (desktop entry)
#   ~/.local/share/icons/hicolor/128x128/apps/junban.png   (icon)
#
# XDG_CONFIG_HOME and XDG_DATA_HOME replace the shown config/data roots when set.
# To uninstall launchers while preserving data: ./uninstall.sh
# ============================================================================

VERSION="1.0.19"

# Colors
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
BOLD='\033[1m'
DIM='\033[2m'
NC='\033[0m'

print_step() { echo -e "${BLUE}==>${NC} $1"; }
print_success() { echo -e "${GREEN}✓${NC} $1"; }
print_warning() { echo -e "${YELLOW}!${NC} $1"; }
print_error() { echo -e "${RED}✗${NC} $1"; }
print_dry() { echo -e "${DIM}[dry-run]${NC} $1"; }
print_info() { echo -e "  ${DIM}$1${NC}"; }

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Default options
DRY_RUN=false
INSTALL_DESKTOP=false
INSTALL_WEB=false
NON_INTERACTIVE=false
WEB_INSTALLED=false
DESKTOP_INSTALLED=false
WEB_FAILED=false
DESKTOP_FAILED=false
WEB_LAUNCHER_TEMP=""
DESKTOP_ENTRY_TEMP=""
STAGED_APPIMAGE=""

cleanup_install_temps() {
    [[ -z "${WEB_LAUNCHER_TEMP:-}" ]] || rm -f -- "$WEB_LAUNCHER_TEMP"
    [[ -z "${DESKTOP_ENTRY_TEMP:-}" ]] || rm -f -- "$DESKTOP_ENTRY_TEMP"
    [[ -z "${STAGED_APPIMAGE:-}" ]] || rm -f -- "$STAGED_APPIMAGE"
}
trap cleanup_install_temps EXIT

# ============================================================================
# Help
# ============================================================================
show_help() {
    cat << EOF
${BOLD}Junban — Install from Source (Linux)${NC} v${VERSION}

${BOLD}USAGE:${NC}
    ./install.sh [OPTIONS]

${BOLD}OPTIONS:${NC}
    -h, --help          Show this help message
    -n, --dry-run       Show what would be done without making changes
    --desktop           Install desktop app only (non-interactive)
    --web               Install web server only (non-interactive)
    --all               Install everything (non-interactive)

${BOLD}EXAMPLES:${NC}
    ./install.sh                  # Interactive — pick what to install
    ./install.sh --desktop        # Just the desktop app
    ./install.sh --web            # Just the web server
    ./install.sh --all            # Everything
    ./install.sh --dry-run        # Preview what would happen

${BOLD}COMPONENTS:${NC}
    Desktop    Verified Tauri AppImage (React + Rust) — needs pnpm, Node.js 22.x, cargo
    Web        Built UI + token-protected loopback server — needs pnpm and Node.js 22+

${BOLD}PLATFORM:${NC}
    This installer currently supports Linux only.

${BOLD}WHEN IS SUDO NEEDED?${NC}
    Only if system build libraries are missing (libwebkit2gtk, etc)
    for the desktop app. This is a one-time package install (apt/dnf).
    The web server needs no system libraries at all.

${BOLD}SUPPORTED DISTROS (desktop only):${NC}
    Ubuntu, Debian, Pop!_OS, Linux Mint (apt)
    Fedora, RHEL, CentOS, Nobara (dnf)
    Arch, Manjaro (pacman)
    openSUSE (zypper)

${BOLD}TO UNINSTALL:${NC}
    ./uninstall.sh

EOF
}

# ============================================================================
# Parse arguments
# ============================================================================
while [[ $# -gt 0 ]]; do
    case $1 in
        -h|--help)
            show_help
            exit 0
            ;;
        -n|--dry-run)
            DRY_RUN=true
            shift
            ;;
        --desktop)
            INSTALL_DESKTOP=true
            NON_INTERACTIVE=true
            shift
            ;;
        --web)
            INSTALL_WEB=true
            NON_INTERACTIVE=true
            shift
            ;;
        --all)
            INSTALL_DESKTOP=true
            INSTALL_WEB=true
            NON_INTERACTIVE=true
            shift
            ;;
        *)
            print_error "Unknown option: $1"
            echo "Run './install.sh --help' for usage."
            exit 1
            ;;
    esac
done

if [[ "$(uname -s)" != "Linux" ]]; then
    print_error "install.sh currently supports Linux only. Use the release installer for your platform instead."
    exit 1
fi

# ============================================================================
# Helpers
# ============================================================================
detect_distro() {
    if [[ -f /etc/os-release ]]; then
        . /etc/os-release
        echo "$ID"
    else
        echo "unknown"
    fi
}

confirm() {
    local prompt="$1"
    local reply
    echo -ne "${YELLOW}?${NC} ${prompt} ${DIM}[Y/n]${NC} "
    read -r reply
    [[ -z "$reply" || "$reply" =~ ^[Yy]$ ]]
}

assert_no_vite_api_token() {
    local env_file
    if [[ "${VITE_API_TOKEN+x}" == "x" ]]; then
        print_error "Refusing to build source web assets while VITE_API_TOKEN is set in the shell."
        print_info "Unset it and rebuild; full-admin tokens must never enter static assets."
        return 1
    fi

    for env_file in \
        "$SCRIPT_DIR/.env" \
        "$SCRIPT_DIR/.env.local" \
        "$SCRIPT_DIR/.env.production" \
        "$SCRIPT_DIR/.env.production.local"; do
        if [[ ( -f "$env_file" || -L "$env_file" ) ]] && \
            grep -Eq '^[[:space:]]*(export[[:space:]]+)?VITE_API_TOKEN[[:space:]]*=' "$env_file"; then
            print_error "Refusing to build source web assets: $(basename "$env_file") defines VITE_API_TOKEN."
            print_info "Remove it and rebuild; enter API_TOKEN at runtime in Settings instead."
            return 1
        fi
    done
}

resolve_native_rust_target() {
    local rust_host
    local -a rust_hosts=()
    mapfile -t rust_hosts < <(rustc -vV | sed -n 's/^host: //p')
    if [[ ${#rust_hosts[@]} -ne 1 || ! "${rust_hosts[0]}" =~ ^[A-Za-z0-9_.-]+$ ]]; then
        print_error "Could not determine the native Rust target safely from rustc -vV."
        return 1
    fi
    rust_host="${rust_hosts[0]}"
    if [[ "$rust_host" != *-linux-* ]]; then
        print_error "The native Rust target is not Linux: $rust_host"
        return 1
    fi
    if [[ -n "${CARGO_BUILD_TARGET:-}" && "$CARGO_BUILD_TARGET" != "$rust_host" ]]; then
        print_error "CARGO_BUILD_TARGET=$CARGO_BUILD_TARGET is not the native target $rust_host."
        print_info "Source AppImage installation is target-native; unset the cross target and retry."
        return 1
    fi
    RUST_TARGET="$rust_host"
}

atomic_install_file() {
    local source_path="$1"
    local destination="$2"
    local mode="$3"
    local destination_dir temporary
    destination_dir="$(dirname "$destination")"
    mkdir -p "$destination_dir"
    temporary="$(mktemp "$destination_dir/.junban-install.XXXXXX")"
    if ! cp -- "$source_path" "$temporary" || ! chmod "$mode" "$temporary"; then
        rm -f -- "$temporary"
        return 1
    fi
    if ! mv -f -- "$temporary" "$destination"; then
        rm -f -- "$temporary"
        return 1
    fi
}

DISTRO=$(detect_distro)

# ============================================================================
# Banner
# ============================================================================
echo ""
echo -e "${CYAN}${BOLD}╔═══════════════════════════════════════════════════════════╗${NC}"
echo -e "${CYAN}${BOLD}║                                                           ║${NC}"
echo -e "${CYAN}${BOLD}║       ${GREEN} ___                 _                    ${CYAN}          ║${NC}"
echo -e "${CYAN}${BOLD}║       ${GREEN}|_  |               | |                   ${CYAN}          ║${NC}"
echo -e "${CYAN}${BOLD}║       ${GREEN}  | | _   _   _ __  | |__    __ _  _ __   ${CYAN}          ║${NC}"
echo -e "${CYAN}${BOLD}║       ${GREEN}  | || | | | | '_ \\ | '_ \\  / _\` || '_ \\  ${CYAN}          ║${NC}"
echo -e "${CYAN}${BOLD}║       ${GREEN}/\\__/ /| |_| | | | | || |_) || (_| || | | | ${CYAN}          ║${NC}"
echo -e "${CYAN}${BOLD}║       ${GREEN}\\____/  \\__,_| |_| |_||_.__/  \\__,_||_| |_| ${CYAN}          ║${NC}"
echo -e "${CYAN}${BOLD}║                                                           ║${NC}"
echo -e "${CYAN}${BOLD}║        Local-first tasks, AI, voice, and plugins          ║${NC}"
echo -e "${CYAN}${BOLD}║                                                           ║${NC}"
echo -e "${CYAN}${BOLD}╚═══════════════════════════════════════════════════════════╝${NC}"
echo ""

if [[ "$DRY_RUN" == "true" ]]; then
    echo -e "${YELLOW}${BOLD}DRY RUN MODE${NC} - No changes will be made"
    echo ""
fi

# ============================================================================
# Interactive component selection
# ============================================================================
if [[ "$NON_INTERACTIVE" == "false" ]]; then
    echo -e "${DIM}  Note: Building from source takes a few minutes on first run.${NC}"
    echo ""
    echo -e "${BOLD}What would you like to install?${NC}"
    echo ""
    echo -e "  ${BOLD}1)${NC} Desktop app        ${DIM}— Tauri desktop app (needs pnpm + Node.js + Rust)${NC}"
    echo -e "  ${BOLD}2)${NC} Web server          ${DIM}— Browser-based, no Rust needed (pnpm + Node.js)${NC}"
    echo -e "  ${BOLD}3)${NC} Everything          ${DIM}— Desktop + Web${NC}"
    echo ""
    echo -ne "${YELLOW}?${NC} Choose an option ${DIM}[1/2/3]${NC} "
    read -r CHOICE
    echo ""

    case "$CHOICE" in
        1) INSTALL_DESKTOP=true ;;
        2) INSTALL_WEB=true ;;
        3) INSTALL_DESKTOP=true; INSTALL_WEB=true ;;
        *)
            print_error "Invalid choice: $CHOICE"
            exit 1
            ;;
    esac
fi

# ============================================================================
# Check prerequisites
# ============================================================================
print_step "Checking prerequisites..."

# Source cargo env if rustup is installed but cargo isn't in PATH yet
if ! command -v cargo &> /dev/null && [[ -f "$HOME/.cargo/env" ]]; then
    source "$HOME/.cargo/env"
fi

MISSING_DEPS=()

if ! command -v pnpm &> /dev/null; then
    MISSING_DEPS+=("pnpm>=10")
else
    PNPM_VERSION="$(pnpm --version 2>/dev/null || true)"
    PNPM_MAJOR="${PNPM_VERSION%%.*}"
    if [[ ! "$PNPM_MAJOR" =~ ^[0-9]+$ || "$PNPM_MAJOR" -lt 10 ]]; then
        MISSING_DEPS+=("pnpm>=10")
    fi
fi

if ! command -v node &> /dev/null; then
    if [[ "$INSTALL_DESKTOP" == "true" ]]; then
        MISSING_DEPS+=("Node.js 22.x (desktop)")
    else
        MISSING_DEPS+=("node>=22")
    fi
else
    NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
    NODE_VERSION="$(node --version 2>/dev/null || echo "unknown")"
    if [[ "$INSTALL_DESKTOP" == "true" ]]; then
        if [[ "$NODE_MAJOR" != "22" ]]; then
            MISSING_DEPS+=("Node.js 22.x (desktop; found $NODE_VERSION)")
        fi
    elif [[ ! "$NODE_MAJOR" =~ ^[0-9]+$ || "$NODE_MAJOR" -lt 22 ]]; then
        MISSING_DEPS+=("node>=22 (found $NODE_VERSION)")
    fi
fi

if [[ "$INSTALL_DESKTOP" == "true" ]]; then
    if ! command -v cargo &> /dev/null || ! command -v rustc &> /dev/null; then
        MISSING_DEPS+=("rust/cargo")
    fi
fi

if [[ ${#MISSING_DEPS[@]} -gt 0 ]]; then
    print_error "Missing dependencies: ${MISSING_DEPS[*]}"
    echo ""
    echo "Install or update them with:"
    echo "  rust:  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
    echo "  pnpm:  corepack enable && corepack prepare pnpm@10.29.1 --activate"
    if [[ "$INSTALL_DESKTOP" == "true" ]]; then
        echo "  node:  Install Node.js 22.x exactly for the desktop AppImage (other Node major versions are incompatible with its Node ABI 127 artifact)."
    else
        echo "  node:  Install Node.js 22 or newer: https://nodejs.org/ or your package manager"
    fi
    exit 1
fi

print_success "Prerequisites OK"

# ============================================================================
# System dependencies (desktop app only)
# ============================================================================
if [[ "$INSTALL_DESKTOP" == "true" ]]; then
    if [[ "$DISTRO" == "ubuntu" || "$DISTRO" == "debian" || "$DISTRO" == "pop" || "$DISTRO" == "linuxmint" ]]; then
        if dpkg -s libayatana-appindicator3-dev &>/dev/null; then
            APPINDICATOR_PKG=""
        elif dpkg -s libappindicator3-dev &>/dev/null; then
            APPINDICATOR_PKG=""
        else
            APPINDICATOR_PKG="libayatana-appindicator3-dev"
        fi
        TAURI_DEPS="libwebkit2gtk-4.1-dev librsvg2-dev patchelf"
        [[ -n "$APPINDICATOR_PKG" ]] && TAURI_DEPS="$TAURI_DEPS $APPINDICATOR_PKG"
        MISSING_TAURI_DEPS=()
        for dep in $TAURI_DEPS; do
            if ! dpkg -s "$dep" &>/dev/null; then
                MISSING_TAURI_DEPS+=("$dep")
            fi
        done
        if [[ ${#MISSING_TAURI_DEPS[@]} -gt 0 ]]; then
            echo ""
            print_warning "Missing Tauri build libraries: ${MISSING_TAURI_DEPS[*]}"
            print_info "These are system libraries needed to compile the desktop app."
            print_info "This is the ONLY step that needs sudo (one-time install)."
            echo ""
            if [[ "$DRY_RUN" == "true" ]]; then
                print_dry "Would run: sudo apt update && sudo apt install -y ${MISSING_TAURI_DEPS[*]}"
            else
                if confirm "Install them now? (requires sudo)"; then
                    if ! sudo apt update; then
                        print_error "Failed to update apt package lists"
                        exit 1
                    fi
                    if ! sudo apt install -y "${MISSING_TAURI_DEPS[@]}"; then
                        print_error "Failed to install required build libraries"
                        exit 1
                    fi
                    print_success "Build libraries installed"
                else
                    echo ""
                    print_info "You can install them manually and re-run this script:"
                    print_info "  sudo apt update && sudo apt install -y ${MISSING_TAURI_DEPS[*]}"
                    exit 1
                fi
            fi
            echo ""
        fi

    elif [[ "$DISTRO" == "fedora" || "$DISTRO" == "rhel" || "$DISTRO" == "centos" || "$DISTRO" == "nobara" ]]; then
        TAURI_DEPS="webkit2gtk4.1-devel librsvg2-devel patchelf libappindicator-gtk3-devel gtk3-devel openssl-devel"
        MISSING_TAURI_DEPS=()
        for dep in $TAURI_DEPS; do
            if ! rpm -q "$dep" &>/dev/null; then
                MISSING_TAURI_DEPS+=("$dep")
            fi
        done
        if [[ ${#MISSING_TAURI_DEPS[@]} -gt 0 ]]; then
            echo ""
            print_warning "Missing Tauri build libraries: ${MISSING_TAURI_DEPS[*]}"
            print_info "These are system libraries needed to compile the desktop app."
            print_info "This is the ONLY step that needs sudo (one-time install)."
            echo ""
            if [[ "$DRY_RUN" == "true" ]]; then
                print_dry "Would run: sudo dnf install -y ${MISSING_TAURI_DEPS[*]}"
            else
                if confirm "Install them now? (requires sudo)"; then
                    sudo dnf install -y "${MISSING_TAURI_DEPS[@]}"
                    print_success "Build libraries installed"
                else
                    echo ""
                    print_info "You can install them manually and re-run this script:"
                    print_info "  sudo dnf install -y ${MISSING_TAURI_DEPS[*]}"
                    exit 1
                fi
            fi
            echo ""
        fi

    elif [[ "$DISTRO" == "arch" || "$DISTRO" == "manjaro" || "$DISTRO" == "endeavouros" ]]; then
        TAURI_DEPS="webkit2gtk-4.1 librsvg patchelf libappindicator-gtk3 openssl"
        MISSING_TAURI_DEPS=()
        for dep in $TAURI_DEPS; do
            if ! pacman -Qi "$dep" &>/dev/null; then
                MISSING_TAURI_DEPS+=("$dep")
            fi
        done
        if [[ ${#MISSING_TAURI_DEPS[@]} -gt 0 ]]; then
            echo ""
            print_warning "Missing Tauri build libraries: ${MISSING_TAURI_DEPS[*]}"
            print_info "These are system libraries needed to compile the desktop app."
            print_info "This is the ONLY step that needs sudo (one-time install)."
            echo ""
            if [[ "$DRY_RUN" == "true" ]]; then
                print_dry "Would run: sudo pacman -S --needed ${MISSING_TAURI_DEPS[*]}"
            else
                if confirm "Install them now? (requires sudo)"; then
                    sudo pacman -S --needed --noconfirm "${MISSING_TAURI_DEPS[@]}"
                    print_success "Build libraries installed"
                else
                    echo ""
                    print_info "You can install them manually and re-run this script:"
                    print_info "  sudo pacman -S --needed ${MISSING_TAURI_DEPS[*]}"
                    exit 1
                fi
            fi
            echo ""
        fi

    elif [[ "$DISTRO" == "opensuse-tumbleweed" || "$DISTRO" == "opensuse-leap" ]]; then
        TAURI_DEPS="webkit2gtk3-devel librsvg-devel patchelf libappindicator3-devel libopenssl-devel"
        MISSING_TAURI_DEPS=()
        for dep in $TAURI_DEPS; do
            if ! rpm -q "$dep" &>/dev/null; then
                MISSING_TAURI_DEPS+=("$dep")
            fi
        done
        if [[ ${#MISSING_TAURI_DEPS[@]} -gt 0 ]]; then
            echo ""
            print_warning "Missing Tauri build libraries: ${MISSING_TAURI_DEPS[*]}"
            print_info "These are system libraries needed to compile the desktop app."
            print_info "This is the ONLY step that needs sudo (one-time install)."
            echo ""
            if [[ "$DRY_RUN" == "true" ]]; then
                print_dry "Would run: sudo zypper install -y ${MISSING_TAURI_DEPS[*]}"
            else
                if confirm "Install them now? (requires sudo)"; then
                    sudo zypper install -y "${MISSING_TAURI_DEPS[@]}"
                    print_success "Build libraries installed"
                else
                    echo ""
                    print_info "You can install them manually and re-run this script:"
                    print_info "  sudo zypper install -y ${MISSING_TAURI_DEPS[*]}"
                    exit 1
                fi
            fi
            echo ""
        fi
    fi
fi

# ============================================================================
# Install pnpm dependencies
# ============================================================================
print_step "Installing Node.js dependencies..."
if [[ "$DRY_RUN" == "true" ]]; then
    print_dry "Would run: pnpm install"
else
    cd "$SCRIPT_DIR"
    pnpm install
fi
print_success "Dependencies ready"

# ============================================================================
# Build and install Web server
# ============================================================================
if [[ "$INSTALL_WEB" == "true" ]]; then
    echo ""
    print_step "Building Junban source web server..."

    WEB_BUILD_OK=true
    if ! assert_no_vite_api_token; then
        WEB_BUILD_OK=false
    elif [[ "$DRY_RUN" == "true" ]]; then
        print_dry "Would run: pnpm build (with no VITE_API_TOKEN source)"
    else
        cd "$SCRIPT_DIR"
        set +e
        pnpm build 2>&1 | tail -5
        BUILD_STATUS=${PIPESTATUS[0]}
        set -e
        if [[ "$BUILD_STATUS" -ne 0 ]]; then
            print_error "Web build failed"
            WEB_BUILD_OK=false
        fi
    fi

    if [[ "$WEB_BUILD_OK" == "true" ]]; then
        print_success "Web build complete"
        WEB_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
        WEB_DATA_HOME="${XDG_DATA_HOME:-$HOME/.local/share}"
        WEB_CONFIG="$WEB_CONFIG_HOME/junban/source-web.json"
        WEB_DATA_DIR="$WEB_DATA_HOME/junban/source-web"
        WEB_LAUNCHER="$HOME/.local/bin/junban-web"

        echo ""
        print_step "Installing private source-web config and launcher..."
        print_info "Launcher: $WEB_LAUNCHER"
        print_info "Config:   $WEB_CONFIG"
        print_info "Data:     $WEB_DATA_DIR/junban.db"

        if [[ "$DRY_RUN" == "true" ]]; then
            print_dry "Would create or reuse a mode-0600 config with a random 256-bit API token"
            print_dry "Would create a launcher that serves dist and the API on 127.0.0.1:4822"
            WEB_INSTALLED=true
        else
            if /usr/bin/env node "$SCRIPT_DIR/scripts/source-web-runtime.mjs" init \
                --config "$WEB_CONFIG" --root "$SCRIPT_DIR" --data "$WEB_DATA_DIR"; then
                mkdir -p "$HOME/.local/bin"
                WEB_LAUNCHER_TEMP="$(mktemp "$HOME/.local/bin/.junban-web.XXXXXX")"
                printf '%s\n' \
                    '#!/usr/bin/env bash' \
                    'set -euo pipefail' \
                    "JUNBAN_SOURCE_ROOT=$(printf '%q' "$SCRIPT_DIR")" \
                    "JUNBAN_SOURCE_CONFIG=$(printf '%q' "$WEB_CONFIG")" \
                    "JUNBAN_SOURCE_DATA=$(printf '%q' "$WEB_DATA_DIR")" \
                    'cd -- "$JUNBAN_SOURCE_ROOT"' \
                    'exec /usr/bin/env node --import tsx "$JUNBAN_SOURCE_ROOT/scripts/source-web-runtime.mjs" --config "$JUNBAN_SOURCE_CONFIG" --root "$JUNBAN_SOURCE_ROOT" --data "$JUNBAN_SOURCE_DATA" "$@"' \
                    > "$WEB_LAUNCHER_TEMP"
                chmod 0755 "$WEB_LAUNCHER_TEMP"
                mv -f -- "$WEB_LAUNCHER_TEMP" "$WEB_LAUNCHER"
                WEB_LAUNCHER_TEMP=""
                WEB_INSTALLED=true
                print_success "Source-web launcher installed"
                print_info "Run: junban-web"
                print_info "Show the first-run token: junban-web token"
            else
                print_error "Source-web config validation or installation failed"
                WEB_FAILED=true
            fi
        fi
    else
        WEB_FAILED=true
    fi

    if [[ "$WEB_FAILED" == "true" && "$INSTALL_DESKTOP" != "true" ]]; then
        exit 1
    fi
fi

# ============================================================================
# Build and install Desktop app
# ============================================================================
if [[ "$INSTALL_DESKTOP" == "true" ]]; then
    echo ""
    print_step "Building a target-native Junban AppImage (this may take a few minutes)..."

    DESKTOP_BUILD_OK=true
    RUST_TARGET=""
    if ! resolve_native_rust_target; then
        DESKTOP_BUILD_OK=false
    else
        print_info "Rust target: $RUST_TARGET"
    fi

    if [[ "$DESKTOP_BUILD_OK" == "true" && "$DRY_RUN" == "true" ]]; then
        print_dry "Would run: pnpm exec tauri build --target $RUST_TARGET"
        print_dry "Would locate exactly one Junban_${VERSION}_*.AppImage for that target"
        print_dry "Would restore the prepared sidecar after linuxdeploy and repack the AppImage"
        print_dry "Would verify the AppImage's exact bundled desktop-server manifest before replacement"
        DESKTOP_INSTALLED=true
    elif [[ "$DESKTOP_BUILD_OK" == "true" ]]; then
        cd "$SCRIPT_DIR"
        set +e
        TAURI_ENV_TARGET_TRIPLE="$RUST_TARGET" CARGO_BUILD_TARGET="$RUST_TARGET" \
            pnpm exec tauri build --target "$RUST_TARGET" 2>&1 | while IFS= read -r line; do
            if [[ "$line" =~ Compiling[[:space:]]+([^ ]+)[[:space:]]+(.+) ]]; then
                printf "  ${DIM}Compiling %s %s${NC}\n" "${BASH_REMATCH[1]}" "${BASH_REMATCH[2]}"
            elif [[ "$line" =~ Bundling[[:space:]]+(.+) ]]; then
                printf "  ${DIM}Bundling %s${NC}\n" "${BASH_REMATCH[1]}"
            elif [[ "$line" =~ Finished ]]; then
                printf "  ${DIM}%s${NC}\n" "$line"
            elif [[ "$line" =~ error ]]; then
                printf "  ${RED}%s${NC}\n" "$line"
            else
                printf "  ${DIM}%s${NC}\n" "$line"
            fi
        done
        BUILD_STATUS=${PIPESTATUS[0]}
        set -e

        if [[ "$BUILD_STATUS" -ne 0 ]]; then
            print_error "Desktop build failed"
            DESKTOP_BUILD_OK=false
        else
            if [[ -n "${CARGO_TARGET_DIR:-}" ]]; then
                if [[ "$CARGO_TARGET_DIR" == /* ]]; then
                    TARGET_ROOT="$CARGO_TARGET_DIR"
                else
                    TARGET_ROOT="$SCRIPT_DIR/$CARGO_TARGET_DIR"
                fi
            else
                TARGET_ROOT="$SCRIPT_DIR/src-tauri/target"
            fi
            APPIMAGE_DIR="$TARGET_ROOT/$RUST_TARGET/release/bundle/appimage"
            shopt -s nullglob
            APPIMAGE_CANDIDATES=("$APPIMAGE_DIR"/Junban_"$VERSION"_*.AppImage)
            shopt -u nullglob
            if [[ ${#APPIMAGE_CANDIDATES[@]} -ne 1 ]]; then
                print_error "Expected exactly one Junban_${VERSION}_*.AppImage in $APPIMAGE_DIR; found ${#APPIMAGE_CANDIDATES[@]}"
                DESKTOP_BUILD_OK=false
            elif [[ -L "${APPIMAGE_CANDIDATES[0]}" || ! -f "${APPIMAGE_CANDIDATES[0]}" ]]; then
                print_error "The AppImage candidate is not a plain file."
                DESKTOP_BUILD_OK=false
            else
                APPIMAGE_PATH="${APPIMAGE_CANDIDATES[0]}"
            fi
        fi
    fi

    if [[ "$DESKTOP_BUILD_OK" == "true" && "$DRY_RUN" != "true" ]]; then
        print_step "Restoring exact sidecar bytes after Linux packaging..."
        if ! /usr/bin/env node "$SCRIPT_DIR/scripts/finalize-source-appimage.mjs" \
            --target "$RUST_TARGET" --bundle "$APPIMAGE_PATH"; then
            print_error "AppImage finalization failed; the previous install was not replaced."
            DESKTOP_BUILD_OK=false
        fi
    fi

    if [[ "$DESKTOP_BUILD_OK" == "true" && "$DRY_RUN" != "true" ]]; then
        mkdir -p "$HOME/.local/bin"
        STAGED_APPIMAGE="$(mktemp --suffix=.AppImage "$HOME/.local/bin/.Junban_${VERSION}.XXXXXX")"
        if ! cp -- "$APPIMAGE_PATH" "$STAGED_APPIMAGE" || ! chmod 0755 "$STAGED_APPIMAGE"; then
            print_error "Could not stage the AppImage; the previous install was not replaced."
            DESKTOP_BUILD_OK=false
        fi
    fi

    if [[ "$DESKTOP_BUILD_OK" == "true" && "$DRY_RUN" != "true" ]]; then
        print_step "Verifying exact bundled desktop-server resources..."
        VERIFY_TEMP_PARENT="${XDG_CACHE_HOME:-$HOME/.cache}/junban"
        mkdir -p "$VERIFY_TEMP_PARENT"
        if [[ -L "$VERIFY_TEMP_PARENT" || ! -d "$VERIFY_TEMP_PARENT" ]]; then
            print_error "AppImage verification cache is not a plain directory: $VERIFY_TEMP_PARENT"
            DESKTOP_BUILD_OK=false
        else
            chmod 0700 "$VERIFY_TEMP_PARENT"
        fi
        if [[ "$DESKTOP_BUILD_OK" == "true" ]] && ! /usr/bin/env node "$SCRIPT_DIR/scripts/verify-source-appimage.mjs" \
            --target "$RUST_TARGET" --bundle "$STAGED_APPIMAGE" \
            --temporary-parent "$VERIFY_TEMP_PARENT"; then
            print_error "AppImage resource verification failed; the previous install was not replaced."
            DESKTOP_BUILD_OK=false
        fi
    fi

    if [[ "$DESKTOP_BUILD_OK" == "true" ]]; then
        print_success "Desktop AppImage build and verification complete"
        ICON_SRC="$SCRIPT_DIR/src-tauri/icons/128x128.png"
        echo ""
        print_step "Installing desktop AppImage to ~/.local (no sudo needed)..."
        print_info "AppImage: ~/.local/bin/junban"
        print_info "Desktop:  ~/.local/share/applications/junban.desktop"
        print_info "Icon:     ~/.local/share/icons/hicolor/128x128/apps/junban.png"

        if [[ "$DRY_RUN" == "true" ]]; then
            print_dry "Would atomically replace ~/.local/bin/junban only after verification"
            print_dry "Would create the desktop entry and install the icon"
        else
            if mv -f -- "$STAGED_APPIMAGE" "$HOME/.local/bin/junban"; then
                STAGED_APPIMAGE=""
                print_success "Verified AppImage installed"

                if [[ -f "$ICON_SRC" && ! -L "$ICON_SRC" ]]; then
                    ICON_DIR="$HOME/.local/share/icons/hicolor/128x128/apps"
                    mkdir -p "$ICON_DIR"
                    atomic_install_file "$ICON_SRC" "$ICON_DIR/junban.png" 0644
                    print_success "Icon installed"
                else
                    print_warning "Icon not found — skipping"
                fi

                mkdir -p "$HOME/.local/share/applications"
                DESKTOP_ENTRY_TEMP="$(mktemp "$HOME/.local/share/applications/.junban.XXXXXX")"
                cat > "$DESKTOP_ENTRY_TEMP" << EOF
[Desktop Entry]
Name=Junban
Comment=A local-first task manager with AI and plugins
Exec=$HOME/.local/bin/junban
Icon=junban
Terminal=false
Type=Application
Categories=Office;ProjectManagement;
EOF
                chmod 0644 "$DESKTOP_ENTRY_TEMP"
                mv -f -- "$DESKTOP_ENTRY_TEMP" "$HOME/.local/share/applications/junban.desktop"
                DESKTOP_ENTRY_TEMP=""
                print_success "Desktop entry created"
                DESKTOP_INSTALLED=true

                if command -v update-desktop-database &>/dev/null; then
                    update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
                fi
                if command -v gtk-update-icon-cache &>/dev/null; then
                    gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
                fi
            else
                print_error "Could not install the verified AppImage; the previous install was preserved."
                DESKTOP_FAILED=true
            fi
        fi
    else
        DESKTOP_FAILED=true
    fi

    if [[ "$DESKTOP_FAILED" == "true" && "$INSTALL_WEB" != "true" ]]; then
        exit 1
    fi
fi

# ============================================================================
# PATH check
# ============================================================================
if [[ "$DRY_RUN" != "true" && ":$PATH:" != *":$HOME/.local/bin:"* ]]; then
    echo ""
    print_warning "~/.local/bin is not in your PATH"
    print_info "Add this to your shell config (~/.bashrc or ~/.zshrc):"
    print_info "  export PATH=\"\$HOME/.local/bin:\$PATH\""
fi

# ============================================================================
# Done!
# ============================================================================
echo ""
if [[ "$WEB_FAILED" == "true" || "$DESKTOP_FAILED" == "true" ]]; then
    echo -e "${YELLOW}${BOLD}Installation finished with errors.${NC}"
elif [[ "$DRY_RUN" == "true" ]]; then
    echo -e "${GREEN}${BOLD}Dry run complete. No changes were made.${NC}"
else
    echo -e "${GREEN}${BOLD}Installation complete.${NC}"
fi
echo ""

if [[ "$INSTALL_DESKTOP" == "true" ]]; then
    if [[ "$DESKTOP_INSTALLED" == "true" ]]; then
        echo -e "  ${GREEN}✓${NC} Junban Desktop AppImage"
        if [[ "$DRY_RUN" == "false" ]]; then
            echo -e "    ${DIM}Launch from your app menu or run: junban${NC}"
        fi
    else
        echo -e "  ${RED}✗${NC} Junban Desktop AppImage was not installed"
    fi
fi
if [[ "$INSTALL_WEB" == "true" ]]; then
    if [[ "$WEB_INSTALLED" == "true" ]]; then
        echo -e "  ${GREEN}✓${NC} Junban Source Web Server"
        if [[ "$DRY_RUN" == "false" ]]; then
            echo -e "    ${DIM}Run: junban-web; retrieve the token with: junban-web token${NC}"
        fi
    else
        echo -e "  ${RED}✗${NC} Junban Source Web Server was not installed"
    fi
fi

echo ""
if [[ "$DRY_RUN" == "true" ]]; then
    echo "Run without --dry-run to actually install."
else
    echo "To remove launchers while preserving source-web data: ./uninstall.sh"
fi
echo ""

if [[ "$WEB_FAILED" == "true" || "$DESKTOP_FAILED" == "true" ]]; then
    exit 1
fi
