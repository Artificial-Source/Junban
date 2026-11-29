#!/usr/bin/env bash
# One locked invocation, four independent sessions, two distinct comparators.
set -euo pipefail
[[ $# == 4 ]] || { echo 'usage: compare-x11.sh BINARY DEB REVISION OUTPUT_PREFIX' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
for variant in default no-compositing; do
    extra=()
    [[ $variant == default ]] || extra=(--diagnostic-no-compositing)
    bash "$here/x11-session.sh" /usr/bin/python3 "$here/linux.py" calibrate --binary "$1" --artifact "$2" --revision "$3" --output "$4-x11-$variant.json" "${extra[@]}"
    bash "$here/x11-session.sh" /usr/bin/python3 "$here/blank.py" --output "$4-blank-$variant.json" "${extra[@]}"
done
