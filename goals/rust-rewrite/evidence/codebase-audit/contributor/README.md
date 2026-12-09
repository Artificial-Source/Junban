# Clean contributor trial

**Verdict at `543b02a9ee6d8a8ba47f666bfe2142ef84b4d9fe`: Linux passed; macOS passed; Windows failed complete restore.** This is a usability trial of the documented steps, not a new release certification. Windows backup creation, scope enforcement, guest use and package installation were not the failing steps. See [the two product-surface failures and the recovery practice](windows-restore.md).

**Windows repair recheck: PASS at `8fdbbfd78dbecf0cb4beb3b3a3bb69ffa0d6f8d9`.** [Real CLI, browser and recovery-only process](https://github.com/Artificial-Source/Junban/actions/runs/47180769046/job/144519094438) restored the intended data after restart. Four individually named storage tests also passed on each of x64 and ARM64. This is a focused rerun of the affected paths, not a claim that all five packages or the Linux benchmark were rebuilt at the repair SHA. Ledger dispositions: `hypothesis-7dd4f17e6b65a58d` (contributor journey) and `hypothesis-ca4017bfe978fbc7` (CI friction).

GitHub-hosted Ubuntu 24.04 x64, macOS 15 arm64 and Windows Server 2025 x64 each checked out the original audit revision `543b02a9ee`; packaging additionally used macOS 15 Intel and Windows 11 ARM. Every product trial asserted a clean Git checkout and no `target`, `dist` or `node_modules`. Tracked source contracts, public keys and historical signed packages are intentionally part of the checkout. No developer PATH, prebuilt local target, prior renderer output, preinstalled Junban, private signing keys, production credentials or physical user session were used. Pinned public actions selected Node 26.13.1, pnpm 12.23.0 and Rust 1.100.0; the reference TS guest separately used Node 24.13.1 and npm 11.18.0.

## Results at the original audit source

| Documented step                                                                 | Linux x64  | macOS arm64 | Windows x64            |
| ------------------------------------------------------------------------------- | ---------- | ----------- | ---------------------- |
| Clean frozen install; production frontend and release binaries                  | PASS       | PASS        | PASS                   |
| Edit contributor link, catch broken target, repair and recheck                  | PASS       | PASS        | PASS                   |
| Task entry focused Vitest                                                       | PASS (10)  | PASS (10)   | PASS (10)              |
| Regenerate OpenAPI + TS; independent check; zero tracked diff                   | PASS       | PASS        | PASS                   |
| CLI status, add, search, complete and undo with returned IDs                    | PASS       | PASS        | PASS                   |
| Issue scoped file, stdio init/read Today; no write tools; revoke/EOF            | PASS       | PASS        | PASS                   |
| Create real complete backup; browser check without mutation                     | PASS       | PASS        | PASS                   |
| Cancel restore, then confirm replacement in a separate profile                  | PASS       | PASS        | FAIL (CLI and browser) |
| Recovery marker reports typed status without creating a database                | PASS (1)   | PASS (1)    | PASS (1)               |
| Actual confirmed backup restore at the recovery HTTP boundary                   | PASS (1)   | PASS (1)    | FAIL (503)             |
| Linux managed installer: start, restart, confirm task and uninstall             | PASS       | N/A         | N/A                    |
| Full five-sample hosted cgroup benchmark                                        | PASS       | N/A         | N/A                    |
| Verify signed registry/packages/include table; Rust native and Wasm references  | PASS       | PASS        | PASS                   |
| TypeScript reference: clean npm install, audit, fresh WIT vs retained WIT       | PASS       | PASS        | PASS                   |
| Copy/build unsigned Rust and TypeScript starters; inspect TS imports/exports    | PASS       | PASS        | PASS                   |
| Installed bundled Pomodoro through four real fenced actions in Chromium         | PASS       | PASS        | PASS                   |
| Build and install matching native package; attest installed main/sibling/assets | PASS (deb) | PASS (dmg)  | PASS (NSIS)            |

[Native package identities](native-packages.tsv) distinguish the first clean build from the independently rebuilt package actually installed. Both Intel and Apple silicon DMGs and both Windows NSIS architectures passed build and installation. No byte reproducibility guarantee is inferred. All 18 original trial jobs reported zero primary dependency-cache hits and zero empty test targets; each workflow ran once. No retry erased the restore failure. Trial logs use the 90-day repository policy, with **zero** uploaded trial artifacts.

The front-door docs edit added a link to backup practice in the throwaway checkout, deliberately named a missing file, required the checker to identify it, repaired the link, reran the checker and removed the trial edit. This is a contributor-visible docs change with a red/green diagnosis, not a whitespace edit. Task entry independently ran ten real cases on each OS. Both generated contracts were written by the generator and compared against an independent second generation and the checked-in files; no audit source changed.

The normal practice used a new destination with a recognizable sentinel. A successful upload/check was not counted as a restore. On Windows the CLI wrote a valid backup, then returned `restore_outcome_unknown`; the browser separately returned `storage_unavailable` only on confirmed replacement. Reopening without a second submission showed the old destination, not the backed-up task. The scoped MCP trial passed a file path (never token contents) to a real subprocess, checked that Today contained the overdue task and `create_task` was absent, revoked the credential and verified the live client failed closed.

Linux's five-sample benchmark used a clean source, optimized server `d4be57beaf8bf00c31791ff6103d76ecb6a62545b7b1cd0076f282720dc1d5b0` and an AMD EPYC 9V74 host. Warm median **7.3711 MiB**, maximum **7.4492 MiB**, peak maximum **7.6953 MiB**, 5/5 cleanups; the harness returned its full-protocol pass. [Sanitized samples](hosted-samples.tsv). This is not desktop PSS, Mac/Windows telemetry, a quick-mode result or a replacement for a matched performance campaign.

The fresh guest checks were structural on all three systems: one `junban:plugin/types@0.1.0` import, one `junban:plugin/guest@0.1.0` export, zero WASI. [All three fresh hashes and sizes](guest-rebuilds.tsv) differ from the 14,975,434-byte retained component (`9cc84add66d2f6371af013724bee0bbc93ef0c2958b37bc81471b8835ac3f132`). The historical signed `.jbp` is a different artifact again. None was rewritten, re-signed or uploaded. Public verification does not clear the separate bundled third-party source and notice hold.

## How to read the receipts

- [Step results](step-results.tsv) give actual Actions step conclusions, start-to-finish seconds and job/step links. [Job results](job-results.tsv) give platform, duration, primary dependency-cache hits, zero-test targets and the frozen pnpm store's actual reused/downloaded counts. Runner tool caches for Node itself are not dependency or build cache hits. [Commands](commands.txt) preserve the shell blocks including placeholders, requested source SHA, expected-failure controls and diagnostics.
- [CI comparison and measured fixes](ci.md) and [the 13+5 baseline job receipts](ci-baseline.tsv) separate ordinary release gates and their retention from these branch-only experiments. The trial did not turn off a gate, create an additional required check or upload installers. The first Windows failure is retained, not overwritten by a successful Linux/macOS run.
- [Authority index](authorities.tsv) maps 279 contiguous ranges across all 14 canonical docs plus README, AGENTS, CLAUDE and CONTRIBUTING to their primary authority on the audited tree. [Fenced examples](fenced-examples.tsv) give all 52 exact fenced spans and separate executed, partial, parsed, traced, unsupported and unrun examples. [Output authorities](artifacts.tsv) distinguish generators, frozen inputs, structural checks and signed objects. Of 141 local links in this front-door corpus, all destinations resolved, including the screenshot; the 23 local fragment references also matched a heading in the static inspection. This was not an external-URL crawl.

## Prose findings handed to the documentation owner

1. README's `git clone --branch wave-4-product` targets the published product branch (`788d58c4a0` when checked), not the SHA of a contributor's review or this trial. Distinguish those purposes. Its debug server/host recipe is not the optimized authoring or measurement recipe.
2. `docs/cli.md:50–52` calls a commented illustration JSON. A JSON decoder failed at line 1, column 27. Use valid JSON or label it a schematic; no tool-catalog failure is implied.
3. `docs/plugins.md:115` recommends `npm run build` in the retained TypeScript reference after a change. `build.mjs:198–200,221–251` overwrites tracked bindings, WASM and provenance while the signed JBP stays immutable. Use `npm run check` for a fresh structural check; direct new authoring to the template. A new reference requires its own deliberate ceremony.
4. `docs/performance.md:35–48`: `--output` writes a JSON file **and** prints the raw report. Redirect stdout when using a shared transcript and publish only the intended projection. These runs used disposable runner profiles.

## Not a pass claim

No live Tailnet/second device, cloud AI provider, personal Claude Desktop/Codex account, native signing/notarization, production updater, interactive Finder/Start menu/notification consent or physical accessibility seat was exercised. The JSON and TOML client examples parsed to identical stdio arguments; that does not test those client applications. The five native packages were actually installed on ephemeral runners, not published. The keyless author handoff and bundled runtime do not prove a new private signing ceremony. Historical benchmark variants, example data transformations and each command not run verbatim are indexed, not passed by association. Distribution remains held pending the owner's separate decision on corresponding source and notices.
