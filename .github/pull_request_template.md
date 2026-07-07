## Summary

-

## Testing

- [ ] `pnpm check`
- [ ] `pnpm test:coverage` (required for CI/test/large-risk changes)
- [ ] `pnpm test:e2e:smoke` or `pnpm test:e2e` (required for UI/E2E-risk changes)
- [ ] security/storage/API/a11y targeted regression tests: _list or explain n/a_
- [ ] other: _describe below_

## Documentation Checklist

- [ ] No doc updates needed; behavior/API/workflow did not change
- [ ] Updated `docs/README.md` ownership mapping if docs scope changed
- [ ] Updated affected reference docs under `docs/frontend/`, `docs/backend/`, or `docs/plugins/`
- [ ] Updated `docs/planning/ROADMAP.md` if status/counts/roadmap changed
- [ ] Updated `AGENTS.md` / `CLAUDE.md` / `PLANS.md` if contributor or agent workflow changed

## Review / Risk Checklist

- [ ] No unauthenticated mutation, destructive test endpoint, plugin trust-boundary, secret, or migration data-loss risk introduced
- [ ] Public API/CLI/MCP/tool/plugin contract changes have runtime validation and tests
- [ ] Accessibility-sensitive UI changes cover keyboard, focus, labels, and contrast

## Notes

-
