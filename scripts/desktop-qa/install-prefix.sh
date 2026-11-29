#!/usr/bin/env bash
# Use only on the same Debian architecture/ABI as the builder. A real dpkg
# transaction without sudo, changing system packages or running scripts outside
# their chroot. The caller supplies a new private directory with trusted ancestors.
set -euo pipefail
if [[ $# != 2 ]]; then echo 'usage: install-prefix.sh /absolute/package.deb /absolute/new/root' >&2; exit 2; fi
deb=$(realpath "$1")
root=$2
[[ $root == /* && ! -e $root ]] || { echo 'expected unused absolute dpkg root' >&2; exit 2; }
umask 022
mkdir -m 700 "$root"
install -d "$root/var/lib/dpkg"
# The prefix contains only Junban; the dynamic loader uses host libraries.
# Check against the real package database before telling dpkg about that split.
dpkg-checkbuilddeps -I -d "$(dpkg-deb -f "$deb" Depends)" -c '' /dev/null
touch "$root/var/lib/dpkg/status"
dpkg --root="$root" --force-not-root --force-depends --no-triggers --install "$deb"
package=$(dpkg-deb -f "$deb" Package)
[[ $(dpkg-query --admindir="$root/var/lib/dpkg" -W '-f=${Status}' "$package") == 'install ok installed' ]]
