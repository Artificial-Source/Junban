# Open-Source Release Documentation Refresh

This ExecPlan is a living document. Keep `Progress`, `Surprises & Discoveries`, `Decision Log`, validation evidence, reviewer findings, and `Outcomes & Retrospective` current as work proceeds.

## Purpose / Big Picture

Prepare Junban's public repository documentation and visual presentation for the release that follows `v1.0.19`. A new visitor should understand what Junban is, see the current product rather than an older UI, install the correct package, discover its major local-first features, understand the packaged one-database/hosted-access model, find contribution and security guidance through GitHub's standard community surfaces, and encounter no knowingly stale, broken, misleading, or secret-bearing documentation.

This work does not publish a release. It makes the checked-in public documentation, screenshots, and community-facing metadata ready for release review while preserving the release process's external platform gates.

## Current Baseline and Evidence

Baseline commit: `552f04d` (`test(desktop): close unified runtime acceptance`), clean working tree.

Observed baseline:

- `README.md` has a strong project introduction, install guidance, a screenshot gallery, core feature summaries, development setup, and documentation links.
- Eleven tracked README screenshots are 1440×900 PNGs, mostly last refreshed on 2026-06-14. They predate the final packaged one-database, hosted-access, autostart, complete-backup, and recent recovery UX.
- GitHub's community profile API currently reports 50% health: it recognizes the README, MIT license, and pull-request template, but not a standard-location Code of Conduct or Contributing file.
- The public GitHub repository currently has no description, homepage, or topics configured. These are external repository settings and cannot be made true by a source commit alone.
- Local Markdown/image link scan found no missing checked-in target.
- The latest public release is `v1.0.19`; the release candidate work is unreleased and includes breaking 1.x task API changes documented in the current README/API docs.
- Linux x64 unified desktop storage is validated. The first pushed target-native macOS/Windows release matrix and the documented GitHub Environment/release-immutability activation checks remain external release gates.

## Target Acceptance Contract

1. **Truthful public entry point**
   - README claims match the current code, package metadata, release workflow, supported platforms, storage ownership, optional AI/voice behavior, plugin trust model, complete backup, hosted access, and Tailscale boundaries.
   - While `releases/latest` remains `v1.0.19`, the default-branch README visibly distinguishes the latest installable release from next-release source/screenshots. Release-facing content is activated as stable only with the succeeding tagged release; signing, package availability, and validated-platform claims require external release evidence.
   - Installation and contributor commands are copy/pasteable and do not imply unvalidated publication or signing state.
   - Release blockers and platform limits are linked rather than hidden.

2. **Current visual set**
   - The README hero and gallery show the current UI using a coherent, representative, non-sensitive demo workspace.
   - Key everyday and differentiating surfaces are represented without redundant near-duplicates: Today, Inbox/capture, Upcoming or Calendar, Matrix/Board, task detail, productivity, command palette, Settings/appearance, and the current data/desktop-hosting or portability surface when it can be captured truthfully.
   - Images use consistent dimensions and theme treatment, have meaningful alt text/captions, contain no real token, path, hostname, personal task content, or external credential, and remain reasonably sized for GitHub rendering.
   - A checked-in reproducible capture workflow is preferred over undocumented manual screenshots if it can use existing Playwright/E2E infrastructure without joining the normal test suite or mutating developer data.

3. **Open-source contributor health**
   - A GitHub-recognized contribution entry file links to the canonical detailed guide.
   - A Code of Conduct is added only after a maintainer explicitly approves its text/version/attribution, policy owner, private enforcement contact, and response channel; this plan must not repurpose the security mailbox or invent an organization policy.
   - Security reporting, issue forms, PR template, license, support guidance, branch target, setup, and release policy agree. GitHub Discussions is currently disabled, so no public doc may direct users there unless an authorized administrator separately enables it and records evidence.
   - `package.json` carries accurate open-source metadata used by the CLI package/release artifacts.

4. **Documentation and advertised-install integrity**
   - Canonical docs affected by the unified desktop architecture and release workflow are reviewed against code.
   - The advertised Linux source desktop installer installs the verified AppImage/resource-complete package rather than a bare Tauri executable, and the advertised source web launcher serves the built UI with an explicit private token/config and usable onboarding path.
   - Installer regression/smoke coverage proves the generated launchers and resource layout without mutating installed desktop or developer data.
   - Local links/images and important external links resolve.
   - `pnpm docs:check`, formatting, lint/typecheck as applicable, screenshot capture, image inspection, secret scan, and `pnpm check` pass.

5. **Release honesty**
   - This plan does not claim target-native macOS/Windows, signing/notarization, immutable-release settings, Environment protection, repository access review, or publication passed without external evidence.

## Progress

- [x] Preserved a clean implementation baseline at `552f04d`.
- [x] Read project instructions, documentation index, README, release guide, and screenshot assets.
- [x] Recorded initial GitHub community-profile and repository-metadata evidence.
- [x] Completed independent documentation and screenshot-workflow audits; material findings DOC-REL-001 through DOC-PLUGIN-006 are tracked below.
- [x] Gated the revised plan: planning recheck approved; RDOC-001 and RDOC-002 are resolved in-plan.
- [x] Implemented a reproducible isolated Playwright capture workflow for browser-visible product surfaces and a real packaged-native capture for hosted access.
- [x] Replaced the generated screenshot set, moved the frozen demo workspace to 2026-07-23, and visually inspected every final candidate image.
- [x] Repaired the advertised Linux source desktop and source-web installers, with isolated contract coverage and canonical setup/troubleshooting guidance.
- [ ] Refresh README, community files, package metadata, and remaining affected canonical docs.
- [x] Resolved DOC-ARCH-003 and DOC-PLUGIN-006: active-transport documentation now names the fetch/Hono owner and the Daily Digest example uses supported async reads with synchronous cached rendering.
- [ ] Validate docs, links, images, security/privacy, build/tests, and repository hygiene.
- [ ] Run a final docs-specialist review and close all material findings.

## Surprises & Discoveries

- GitHub does not currently recognize the detailed `docs/guides/CONTRIBUTING.md` as the repository's standard contribution file, even though it is linked from the README.
- Current screenshot files are already compact (roughly 48–92 KiB each), so visual currency and coverage—not raw size—are the primary reason to refresh them.
- The repository's external description/topics are empty despite a substantial README. Source documentation can recommend and record the desired values, but changing GitHub settings is a separate external action.
- `install.sh --desktop` currently copies the bare `target/release/asf-junban` binary and omits mandatory Tauri `desktop-server` resources, so the documented source desktop install fails packaged admission.
- `install.sh --web` builds `dist` but launches `src/server.ts` without `API_SERVE_FRONTEND=true` or an explicit token, so it neither serves the UI nor admits protected API calls.
- Several contributor docs retained pre-cutover Tauri/browser direct-service and historical AppData wording even though the canonical active architecture is fetch to one Hono/better-sqlite3 owner; ADR 0002 also needs an explicit supersession/addendum.
- The current release channel is unsigned for Apple/Windows OS trust even though README install prose does not warn users about expected Gatekeeper/SmartScreen behavior.
- The plugin `Daily Digest` example promises task/project reads but only renders static text and logs refresh; its permissions and example count also drifted.
- A concise generated gallery is more readable than the current eleven-image set. Today, task detail, project board, populated calendar, productivity, and Matrix cover the product; hosted access was captured from a real isolated packaged runtime and was never simulated in Vite/Tauri dev.
- The first generated pass retained a 2025-06-18 clock. Because these are pre-release current-state assets, the canonical frozen workspace now uses Thursday 2026-07-23; rerunning the capture produced consistent populated views at that date.
- The host shell currently resolves Node 24 first while Junban's native addon is built for Node 22 ABI 127. Documentation validation and screenshot commands must run with `/usr/bin` first in `PATH` on this machine, per the existing project constraint.

## Decision Log

### D1 — Curated gallery instead of one screenshot per feature

Accepted. The README should quickly communicate the product, not become an exhaustive visual manual. Use a hero plus a compact gallery of major workflows and differentiators. Link to canonical docs for depth.

### D2 — Reproducible capture over ad hoc manual capture

Preferred. A small Playwright capture command should start the existing isolated E2E server graph, seed only synthetic data, select themes/viewports deterministically, and write tracked files. It must not enter the default Playwright suite, mutate the normal dev database, or require cloud credentials. A packaged-only native control may use a separately documented native capture if truthful browser simulation would misrepresent the product.

Alternatives considered:

- **Keep the June screenshots:** lowest effort but visibly omits major current product behavior and will drift again.
- **Manually click and screenshot every view:** flexible but not reproducible and easy to seed inconsistently or leak local data.
- **Generate a screenshot for every feature:** comprehensive but noisy, expensive to maintain, and poor README information design.

### D3 — Canonical long-form docs with thin GitHub-recognized entry files

Preferred. Keep detailed contribution/security architecture in `docs/`; add a concise root `CONTRIBUTING.md` that points to the canonical guide and a standard Code of Conduct rather than duplicating the detailed contributor guide.

### D4 — External repository metadata remains an explicit activation step

Accepted. Record recommended description/topics/homepage/social-preview values. Repository-setting mutations are recommendation-only unless the user or a named authorized administrator separately approves them; if approved, retain before/after API evidence. Do not imply a source commit changed them.

### D5 — Default-branch documentation must distinguish source from the latest release

Accepted. `developer` is both the default integration branch and release source, so current screenshots may show next-release behavior before `releases/latest` changes. The README must place a visible release-status note near install/screenshots: latest stable remains `v1.0.19`; current source/screenshots represent the next release. Release preparation removes or advances that note only after the tagged candidate and external platform/signing evidence exist. Stable package/signing/support claims remain owned by `docs/guides/RELEASES.md` and actual GitHub release evidence.

### D6 — Community policy requires maintainer authority

Accepted. A thin root `CONTRIBUTING.md` can be added from the existing approved contributor guide. A Code of Conduct cannot be invented by an implementation worker: record the maintainer-approved standard/version, attribution, policy owner, enforcement contact, and support channel first. Until then, mark it externally blocked rather than silently assigning `security@asfgroup.org`. GitHub Discussions is disabled at baseline, so `.github/ISSUE_TEMPLATE/config.yml` must not point there unless enablement is separately authorized and verified.

## Context and Orientation

Primary public surfaces:

- `README.md`
- `screenshots/`
- `public/images/`
- `package.json`
- `LICENSE`
- `CHANGELOG.md`
- `.github/SECURITY.md`
- `.github/ISSUE_TEMPLATE/`
- `.github/pull_request_template.md`
- `docs/README.md`
- `docs/guides/CONTRIBUTING.md`
- `docs/guides/SETUP.md`
- `docs/guides/ARCHITECTURE.md`
- `docs/guides/RELEASES.md`
- `docs/guides/SECURITY.md`
- `docs/guides/TROUBLESHOOTING.md`
- `docs/planning/ROADMAP.md`

Screenshot infrastructure candidates:

- `playwright.config.ts`
- `tests/e2e/helpers.ts`
- package scripts in `package.json`
- UI views/settings under `src/ui/`

The capture workflow must use Node 22 and pnpm 10.29.1. On this host, invoke `/usr/bin/env` explicitly or ensure the Node 22 bin directory precedes `~/.local/bin`.

## Full Plan of Work

### Phase 1 — Audit and plan gate

1. Inventory every README claim, screenshot, public community file, canonical-doc owner, and release-facing package/config field.
2. Compare claims to current code and release workflow.
3. Use independent docs and screenshot-workflow audits to identify material drift and optional polish.
4. Update this plan with stable finding IDs and obtain a planning/release-doc gate.

### Phase 2 — Reproducible screenshots

1. Build a dedicated capture command outside the normal Playwright test set.
2. Start an isolated server-backed graph using a private disposable database and explicit synthetic API credential.
3. Seed a coherent workspace with projects, sections, tags, priorities, due dates, recurrence, completed history, subtasks, comments, reminders, and plugin/example data only where the actual product exposes it.
4. Capture the curated light/dark desktop set at a consistent viewport; capture a mobile image only if it materially improves the README.
5. For packaged-only desktop-hosting controls, either capture the actual packaged UI with redacted synthetic config or use a different truthful public surface. Never fake packaged capability in a browser screenshot.
6. Optimize images losslessly or with visually inspected high quality, review each image, and scan visible/textual evidence for secrets and host-specific values.

### Phase 3 — Repair advertised source installers

1. Change Linux desktop source installation to install a resource-complete verified AppImage/package, never the bare Tauri executable.
2. Change source web installation to generate/reuse a private explicit token/config, serve the built frontend on loopback, use a stable source-web data path, and give the user an intentional way to retrieve the token for first-run connection.
3. Update uninstall/data-retention behavior and setup/troubleshooting guidance without deleting user data implicitly.
4. Add isolated installer contract/smoke tests for dry-run paths, generated launchers, frontend serving/auth, and resource verification.

### Phase 4 — Public documentation and community health

1. Reorder/refine README around: product value, current hero/gallery, install, first run, core features, local data/backup/hosted access, interfaces, development, docs, contributing, security, license.
2. Add or repair GitHub-recognized contribution/conduct/support entry points while keeping one canonical detailed guide.
3. Complete accurate package metadata.
4. Synchronize canonical architecture, setup, release, troubleshooting, security, roadmap, and changelog wording only where audit evidence shows drift.
5. Add the explicit latest-release versus next-release/source boundary before publishing new screenshots or hosted-access claims; release preparation owns later activation as stable.
6. Add a Code of Conduct only after the maintainer-policy checkpoint is satisfied. Remove or replace the disabled Discussions contact link unless enablement receives separate administrator approval.
7. Record recommended external GitHub description/topics/homepage/social-preview; keep mutations recommendation-only unless separately authorized, and record before/after evidence if applied.

### Phase 5 — Validation and final review

1. Run the capture workflow from a clean/disposable environment and prove it does not mutate developer or packaged data.
2. Verify every README image exists, decodes, has expected dimensions, and is referenced exactly as intended.
3. Run local Markdown link/image checks and bounded external-link checks.
4. Run `pnpm docs:check`, format checks, `pnpm check`, and any focused script tests.
5. Run secret/path/hostname scans over the public images' seed source and documentation.
6. Inspect `git diff`, generated image sizes, running processes/ports, and working-tree status.
7. Obtain one final docs-specialist review; fix each material finding and record a stable finding ledger.

## Concrete Steps

Commands will be refined after the audit. Expected baseline:

```bash
export PATH="$HOME/.nvm/versions/node/v22.22.0/bin:$PATH"
pnpm <readme-screenshot-command>
pnpm docs:check
pnpm format:check
pnpm check
pnpm build
```

GitHub/public checks:

```bash
gh api repos/Artificial-Source/Junban/community/profile
gh repo view Artificial-Source/Junban --json description,homepageUrl,repositoryTopics
```

## Validation and Acceptance

Required local evidence:

- screenshot capture command exits zero from isolated state;
- final images decode and visually match current UI;
- no real token, path, Tailnet hostname, email, or personal task data appears;
- README and docs contain no missing local target;
- important external links return an expected success/redirect response;
- `pnpm docs:check` passes;
- `pnpm check` passes;
- production build passes if package/scripts are changed;
- final docs review has no open material finding;
- working tree is clean after focused commits.

External release blockers remain governed by `docs/guides/RELEASES.md`, especially the first pushed target-native matrix, required GitHub Environment protection, signing/notarization activation, immutable `v*` tag rules, release-access review, and draft/publication approvals.

## Idempotence and Recovery

- Screenshot capture uses a disposable private database and may be rerun safely.
- Capture writes only the explicit tracked screenshot filenames after the browser reaches a verified state.
- Keep previous screenshot files until replacements are decoded and visually inspected; Git can restore any rejected image.
- Documentation edits are ordinary Git changes and can be reverted independently.
- External GitHub metadata changes, if approved, must be recorded with the prior and new values and are reversible via repository settings.

## Reviewers and Checkpoints

- Planning gate: initial review blocked on RDOC-001/RDOC-002; the revised release-state and policy-authority rules received APPROVE with no remaining blocker.
- Implementation review: docs auditor focused on truthfulness, onboarding, links, contribution health, and screenshot claims.
- Test/CI checkpoint: inspect capture isolation and ensure it is excluded from the ordinary test suite unless deliberately invoked; inspect source-installer fixtures/smokes for private disposable paths and no destructive user-data behavior.

Finding ledger:

| ID | Status | Finding | Resolution |
| --- | --- | --- | --- |
| RDOC-001 | fixed-in-plan | Default-branch next-release screenshots/claims could be mistaken for features in `releases/latest` v1.0.19 | Added explicit release-state ownership, visible README labeling, and activation sequencing tied to tagged/external evidence |
| RDOC-002 | fixed-in-plan; policy checkpoint pending | Plan could invent a Code of Conduct owner/contact and relied on disabled Discussions | Added maintainer approval checkpoint; prohibited mailbox/channel invention and unauthorized repository-setting mutations |
| DOC-REL-001 | fixed | `install.sh --desktop` copied a bare Tauri binary without mandatory server resources | Installer now builds exactly one native AppImage, extracts and verifies the exact bundled desktop-server manifest/resources, and atomically replaces the previous executable only after verification; isolated installer tests cover rejection paths |
| DOC-INSTALL-002 | fixed | `install.sh --web` did not serve `dist` and had no usable explicit token path | Source-web install now generates/reuses a private validated config and token, serves built UI plus protected API on loopback, preserves data on uninstall, and has contract/smoke coverage |
| DOC-ARCH-003 | fixed | Contributor docs contradicted the one-Hono-owner active architecture | Normalized the audited contributor, architecture, frontend, performance, and ADR locations; retained sql.js only as explicitly internal characterization/cutover/recovery coverage |
| DOC-RELEASE-004 | open | README/current release omit unsigned macOS/Windows OS-trust caveat | Add truthful stable-channel warning; external release-body change remains authorization-dependent |
| DOC-SUPPORT-005 | open | Issue chooser points to disabled Discussions | Replace with an active support route unless enablement is separately authorized |
| DOC-PLUGIN-006 | fixed | Daily Digest plugin tutorial did not implement its stated behavior | Replaced static text with supported async task/project reads, a synchronous text-panel cache, command refresh, required permissions, and the correct example count |
| SCREEN-001 | fixed | Eleven June screenshots were redundant and predated current UI/runtime work | Added isolated `pnpm screenshots:readme`, regenerated seven populated 1440x900 views at the fixed 2026-07-23 clock, visually inspected them, and captured hosted access from a real isolated packaged runtime with a masked token and synthetic `.example` hostname |

## Artifacts and Notes

- Live plan: `goals/release-documentation-refresh/execplan.md`
- Existing screenshot directory: `screenshots/`
- Final validation evidence will be recorded in this plan rather than adding a second large dogfood artifact tree unless a reviewer requires retained evidence.

## Outcomes & Retrospective

Pending implementation and validation.
