#!/usr/bin/env bash
set -euo pipefail

# Remove this workaround once actions/runner-images#15501 is fixed.
sources=/etc/apt/sources.list.d/ubuntu.sources
legacy=/etc/apt/sources.list
if [[ -s "$sources" ]]; then
  exit 0
fi
if [[ -r "$legacy" ]] && grep -Eq '^[[:space:]]*deb(-src)?[[:space:]]+(\[[^]]*\][[:space:]]+)?([^[:space:]]*/(ubuntu(-ports)?/?|apt-mirrors\.txt)|mirror://mirrors\.ubuntu\.com/[^[:space:]]+)[[:space:]]' "$legacy"; then
  exit 0
fi

source /etc/os-release
codename=${VERSION_CODENAME:?Ubuntu version codename is missing}
writer=(tee)
if (( EUID != 0 )); then
  writer=(sudo tee)
fi
"${writer[@]}" "$sources" >/dev/null <<EOF
Types: deb
URIs: http://archive.ubuntu.com/ubuntu/
Suites: $codename $codename-updates $codename-backports
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg

Types: deb
URIs: http://security.ubuntu.com/ubuntu/
Suites: $codename-security
Components: main restricted universe multiverse
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
EOF
printf '::warning::Restored missing Ubuntu APT sources on runner image %s. https://github.com/actions/runner-images/issues/15501\n' "${ImageVersion:-unknown}"
