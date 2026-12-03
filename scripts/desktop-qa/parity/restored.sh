#!/usr/bin/env bash
set -euo pipefail
case "$1" in
    browser)
        input=$(cat "$R1_RUN/suite-path")/input
        PLAYWRIGHT_JSON_OUTPUT_FILE="$R1_RUN/restored.json" node "$PWD/node_modules/@playwright/test/cli.js" test \
            -c "$input/playwright.config.ts" --project=functional --workers=1 --retries=0 \
            --reporter=list,json --output="$R1_RUN/restored-out" 'rc-.*\.spec\.ts$'
        ;;
    rust)
        cargo test --locked -p junban-ai --test provider_authority --test provider_contract
        cargo test --locked -p junban-domain --test parsers quick_entry_
        cargo test --locked -p junban-server --lib -- \
            rc_preferences:: schedule_preview::tests:: extract_preview_is_read_and_schedule_previews_do_not_mutate \
            local_model_action_requires_operator_and_confirmed_target_before_egress \
            diagnostics_counts_include_inbox_tasks_without_exposing_task_text \
            today_frog_ignores_future_and_undated_tasks_without_changing_quick_wins \
            cloud_speech_openapi_csp_and_catalog_authorities_are_exact \
            cloud_speech_routes_authorize_parse_and_validate_before_egress \
            speech_and_ai_reconfigure_drop_both_lazy_runtimes_even_when_commit_fails
        ;;
    *) exit 2 ;;
esac
