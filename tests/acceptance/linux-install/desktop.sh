#!/usr/bin/env bash
# Exercise apt install/remove, not desktop launch. Requires bubblewrap user
# namespaces and the package's dependencies already installed on this host.
set -euo pipefail
[[ $# == 1 && $EUID != 0 ]] || { echo 'Run as a normal user: desktop.sh reviewed-local.deb' >&2; exit 2; }
deb=$(realpath -e -- "$1")
repo=$(cd "$(dirname "$0")/../../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$work/var/"{lib/apt/lists,lib/dpkg/{info,updates,triggers},cache/apt/archives/partial,log/apt,tmp} "$work/root/var/lib/dpkg"
# Reuse the real dependency and file-ownership records, not the host's live
# database or maintainer scripts. Only Junban's payload goes into the new root.
cp /var/lib/dpkg/status "$work/var/lib/dpkg/"
if [[ -f /var/lib/dpkg/arch ]]; then cp /var/lib/dpkg/arch "$work/var/lib/dpkg/"; fi
rsync -r --include='*.list' --exclude='*' /var/lib/dpkg/info/ "$work/var/lib/dpkg/info/"
printf 'APT::Sandbox::User "root";\nDPkg::Options { "--root=/mnt"; "--no-triggers"; };\n' > "$work/apt.conf"
bwrap --die-with-parent --unshare-user --uid 0 --gid 0 --unshare-pid --unshare-ipc --unshare-net --unshare-uts \
    --ro-bind / / --bind "$work/root" /mnt --bind "$work/var" /var \
    --bind "$work/var/lib/dpkg" /mnt/var/lib/dpkg --ro-bind /var/lib/apt/lists /var/lib/apt/lists \
    --dev /dev --proc /proc --tmpfs /tmp --tmpfs /run --ro-bind "$work/apt.conf" /tmp/apt.conf \
    --ro-bind "$deb" /tmp/Junban.deb --ro-bind "$repo" /tmp/checkout --chdir /tmp/checkout \
    --setenv TMPDIR /tmp --setenv APT_CONFIG /tmp/apt.conf --setenv DEBIAN_FRONTEND noninteractive -- /bin/sh -ec '
        ./scripts/linux-install/install.sh --desktop /tmp/Junban.deb
        dpkg-query -W -f="\${Status}\n" junban | grep -Fx "install ok installed"
        test -x /mnt/usr/bin/junban-desktop
        printf "y\n" | ./scripts/linux-install/uninstall.sh --desktop
        test ! -e /mnt/usr/bin/junban-desktop
    '
