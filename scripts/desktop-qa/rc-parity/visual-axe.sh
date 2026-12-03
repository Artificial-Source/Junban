#!/usr/bin/env bash
# Run only inside the authorized heavy reservation, from the integration checkout.
set -euo pipefail
umask 077
: "${FROZEN:?Need RcFinish-provided Git SHA}" "${TMPDIR:?Use private RcParity scratch}" "${PLAYWRIGHT_BROWSERS_PATH:?Need absolute browser cache}"
[[ $TMPDIR == "$SCRATCH"/* && $PLAYWRIGHT_BROWSERS_PATH == /* ]]
[[ $(git rev-parse HEAD) == "$FROZEN" && $(node --version) == v26.13.1 ]]
[[ -f dist/index.html && -f target/qa-web/index.html && -x target/release/junban-server && -x target/release/junban-plugin-host ]]
[[ $(fc-match --format='%{family}' system-ui) == 'Noto Sans' && $(basename "$(fc-match --format='%{file}' 'Noto Sans:weight=medium')") == NotoSans-Medium.ttf && $(basename "$(fc-match --format='%{file}' 'Noto Sans:weight=demibold')") == NotoSans-SemiBold.ttf ]]
run=$(mktemp -d "$R1_RUN"/visual-axe.XXXXXX)
printf '%s\n' "$run" >"${R1_RUN:?}/suite-path"
mkdir -p "$run/input" "$run/out"
# These specs copy legacy PNGs beside themselves. Keep those writes outside integrate,
# whereas process.cwd() must point at its exact production/QA distributions and server.
git archive "$FROZEN" playwright.config.ts package.json tests/e2e | tar -x -C "$run/input"
ln -s "$PWD/node_modules" "$run/input/node_modules"
unset CAPTURE_PRODUCT_VISUAL PWTEST_CLI_HEADLESS_SHELL PLAYWRIGHT_UPDATE_SNAPSHOTS
export PLAYWRIGHT_JSON_OUTPUT_FILE="$run/results.json"
printf 'Results directory: %s\n' "$run"
rc=0
pnpm exec playwright test -c "$run/input/playwright.config.ts" --project=visual-phase-2 --project=visual-phase-3 --project=visual-phase-4 --project=visual-phase-6 --project=visual-phase-7 --project=visual-product --project=axe --project=axe-phase-6 --workers=1 --retries=0 --reporter=list,json --output="$run/out" >"$run/suite.log" 2>&1 || rc=$?
printf '%s\n' "$rc" >"$run/suite.exit"
# The functional project owns the chrome axe check and the three RC golden images.
renderer_rc=0
PLAYWRIGHT_JSON_OUTPUT_FILE="$run/renderer-axe.json" node "$PWD/node_modules/@playwright/test/cli.js" test -c "$run/input/playwright.config.ts" --project=functional desktop-renderer.functional.spec.ts rc-capture.spec.ts rc-triage.spec.ts --grep='the desktop titlebar follows the theme|a weekly template creates two independent recurring tasks|row menu is readable and keyboard-operable' --workers=1 --retries=0 --reporter=list,json --output="$run/renderer-out" >"$run/renderer.log" 2>&1 || renderer_rc=$?
printf '%s\n' "$renderer_rc" >"$run/renderer.exit"
if (( ! rc )); then rc=$renderer_rc; fi
exit "$rc"
