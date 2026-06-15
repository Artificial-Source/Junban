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
#   ~/.local/bin/junban                                    (desktop binary)
#   ~/.local/share/applications/junban.desktop             (desktop entry)
#   ~/.local/share/icons/hicolor/128x128/apps/junban.png   (icon)
#
# To uninstall: ./uninstall.sh
# ============================================================================

VERSION="1.0.13"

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
    Desktop    Tauri app (React + Rust) — needs pnpm, Node.js, cargo
    Web        Standalone server — needs pnpm, Node.js only (no Rust)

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
    MISSING_DEPS+=("node>=22")
else
    NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
    if [[ ! "$NODE_MAJOR" =~ ^[0-9]+$ || "$NODE_MAJOR" -lt 22 ]]; then
        MISSING_DEPS+=("node>=22")
    fi
fi

if [[ "$INSTALL_DESKTOP" == "true" ]]; then
    if ! command -v cargo &> /dev/null; then
        MISSING_DEPS+=("rust/cargo")
    fi
fi

if [[ ${#MISSING_DEPS[@]} -gt 0 ]]; then
    print_error "Missing dependencies: ${MISSING_DEPS[*]}"
    echo ""
    echo "Install or update them with:"
    echo "  rust:  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
    echo "  pnpm:  corepack enable && corepack prepare pnpm@10.29.1 --activate"
    echo "  node:  https://nodejs.org/ or your package manager"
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
    print_step "Building Junban web server..."

    if [[ "$DRY_RUN" == "true" ]]; then
        print_dry "Would run: pnpm build"
    else
        cd "$SCRIPT_DIR"
        set +e
        pnpm build 2>&1 | tail -5
        BUILD_STATUS=${PIPESTATUS[0]}
        set -e

        if [[ "$BUILD_STATUS" -ne 0 ]]; then
            print_error "Web build failed"
            exit "$BUILD_STATUS"
        fi
    fi
    print_success "Web build complete"

    echo ""
    print_step "Installing web server launcher to ~/.local/bin..."
    print_info "Launcher: ~/.local/bin/junban-web"

    if [[ "$DRY_RUN" == "true" ]]; then
        print_dry "Would create launcher script at ~/.local/bin/junban-web"
    else
        mkdir -p "$HOME/.local/bin"
        cat > "$HOME/.local/bin/junban-web" << LAUNCHER
#!/usr/bin/env bash
# Junban Web Server launcher
cd "$SCRIPT_DIR"
exec node --import tsx src/server.ts "\$@"
LAUNCHER
        chmod +x "$HOME/.local/bin/junban-web"
        print_success "Web server launcher installed"
        print_info "Run: junban-web (starts on port 4822)"
    fi
fi

# ============================================================================
# Build and install Desktop app
# ============================================================================
if [[ "$INSTALL_DESKTOP" == "true" ]]; then
    echo ""
    print_step "Building Junban desktop app (this may take a few minutes)..."

    if [[ "$DRY_RUN" == "true" ]]; then
        print_dry "Would run: pnpm tauri build"
    else
        cd "$SCRIPT_DIR"
        set +e
        pnpm tauri build 2>&1 | while IFS= read -r line; do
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
            echo ""
            print_error "Desktop build failed"
            print_info "Check the build output above for errors."
            if [[ "$INSTALL_WEB" != "true" ]]; then
                exit "$BUILD_STATUS"
            fi
        else
            RELEASE_DIR="$SCRIPT_DIR/src-tauri/target/release"
            BINARY_NAME=""
            for name in asf-junban junban "ASF Junban"; do
                if [[ -f "$RELEASE_DIR/$name" ]]; then
                    BINARY_NAME="$name"
                    break
                fi
            done

            if [[ -z "$BINARY_NAME" ]]; then
                echo ""
                print_error "Desktop build failed — no binary found in $RELEASE_DIR"
                print_info "Check the build output above for errors."
                # Don't exit if web was also selected — that part succeeded
                if [[ "$INSTALL_WEB" != "true" ]]; then
                    exit 1
                fi
            fi
        fi
    fi

    if [[ -n "${BINARY_NAME:-}" || "$DRY_RUN" == "true" ]]; then
        print_success "Desktop build complete"

        ICON_SRC="$SCRIPT_DIR/src-tauri/icons/128x128.png"

        echo ""
        print_step "Installing desktop app to ~/.local (no sudo needed)..."
        print_info "Binary:  ~/.local/bin/junban"
        print_info "Desktop: ~/.local/share/applications/junban.desktop"
        print_info "Icon:    ~/.local/share/icons/hicolor/128x128/apps/junban.png"

        if [[ "$DRY_RUN" == "true" ]]; then
            print_dry "Would copy binary to ~/.local/bin/junban"
            print_dry "Would create desktop entry"
            print_dry "Would install icon"
        else
            # Binary
            mkdir -p "$HOME/.local/bin"
            cp "$RELEASE_DIR/$BINARY_NAME" "$HOME/.local/bin/junban"
            chmod +x "$HOME/.local/bin/junban"
            print_success "Binary installed"

            # Icon
            if [[ -f "$ICON_SRC" ]]; then
                ICON_DIR="$HOME/.local/share/icons/hicolor/128x128/apps"
                mkdir -p "$ICON_DIR"
                cp "$ICON_SRC" "$ICON_DIR/junban.png"
                print_success "Icon installed"
            else
                print_warning "Icon not found — skipping"
            fi

            # Desktop entry
            mkdir -p "$HOME/.local/share/applications"
            cat > "$HOME/.local/share/applications/junban.desktop" << EOF
[Desktop Entry]
Name=Junban
Comment=A local-first task manager with AI and plugins
Exec=$HOME/.local/bin/junban
Icon=junban
Terminal=false
Type=Application
Categories=Office;ProjectManagement;
EOF
            print_success "Desktop entry created"

            if command -v update-desktop-database &>/dev/null; then
                update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
            fi

            # Update icon cache if available
            if command -v gtk-update-icon-cache &>/dev/null; then
                gtk-update-icon-cache -f -t "$HOME/.local/share/icons/hicolor" 2>/dev/null || true
            fi
        fi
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
echo -e "${GREEN}${BOLD}╔═══════════════════════════════════════════════════════════╗${NC}"
if [[ "$DRY_RUN" == "true" ]]; then
    echo -e "${GREEN}${BOLD}║              Dry Run Complete!                            ║${NC}"
else
    echo -e "${GREEN}${BOLD}║              Installation Complete!                       ║${NC}"
fi
echo -e "${GREEN}${BOLD}╚═══════════════════════════════════════════════════════════╝${NC}"
echo ""

if [[ "$INSTALL_DESKTOP" == "true" && -n "${BINARY_NAME:-}" ]]; then
    echo -e "  ${GREEN}✓${NC} Junban Desktop App"
    if [[ "$DRY_RUN" == "false" ]]; then
        echo -e "    ${DIM}Launch from your app menu or run: junban${NC}"
    fi
fi
if [[ "$INSTALL_WEB" == "true" ]]; then
    echo -e "  ${GREEN}✓${NC} Junban Web Server"
    if [[ "$DRY_RUN" == "false" ]]; then
        echo -e "    ${DIM}Run: junban-web (starts on port 4822)${NC}"
    fi
fi

echo ""
if [[ "$DRY_RUN" == "true" ]]; then
    echo "Run without --dry-run to actually install."
else
    echo "To uninstall: ./uninstall.sh"
fi
echo ""
