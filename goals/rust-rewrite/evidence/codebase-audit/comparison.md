# Shape audit: release candidate to integrated audit

**The audit removed an unused task-list implementation, not a storage boundary.** The renderer no longer has `useTasks` or its private harness. The two long functions that disappeared belonged to those files. Today and Inbox still use `useViewTasks` → `useTaskQuery`; burst coalescing and ambiguous-write coverage moved to tests of that live path. The one SQLite writer, eight-slot queue and commit → publish → reply order remain. Distribution is still on hold.

[Before](before/README.md): `78c6d1614525d5c13230d1bcec749b79f71ada15`. [After](after/README.md): `7658f13cf17b3db3e5867de58e5cbf9fe10cfd1c`. The [stable-ID decisions](ledger/dispositions.tsv) are the review result; the [scanner join](https://github.com/Artificial-Source/Junban/blob/72424dc68808c36c0abe8159ef38b7df6a38a77c/goals/rust-rewrite/evidence/codebase-audit/ledger/comparison.tsv) records measurements, not decisions.

## What changed

| Physical LOC           | All source: before → after |  Delta | Rust only: before → after | Delta |
| ---------------------- | -------------------------: | -----: | ------------------------: | ----: |
| Handwritten production |          198,888 → 198,424 |   −464 |         136,439 → 136,431 |    −8 |
| Handwritten test       |          150,798 → 150,121 |   −677 |         104,418 → 104,407 |   −11 |
| Generated              |            67,342 → 67,342 |      0 |           26,143 → 26,143 |     0 |
| Tooling                |            42,212 → 42,271 |    +59 |             2,271 → 2,271 |     0 |
| Total                  |          459,240 → 458,158 | −1,082 |         269,271 → 269,252 |   −19 |

The 344-line hook and its 488-line harness account for most of the change. The functional browser suite lost 184 test lines, but retained authenticated CRUD, cross-tab reversal and the real reminder lifecycle. Conversely, the staged-download child added 57 production lines while the routes root lost 69; the shared reader/permit lifetime and exact 55-byte HTTP response, not either line count, justify the extraction. The audit added both a 56-line package-source verifier and a separate 56-line test. [Renderer outcomes](renderer.md) · [Rust outcomes](rust.md) · [module-level LOC](https://github.com/Artificial-Source/Junban/blob/72424dc68808c36c0abe8159ef38b7df6a38a77c/goals/rust-rewrite/evidence/codebase-audit/after/modules.tsv).

| Inventory                                        |     Before |      After | Delta |
| ------------------------------------------------ | ---------: | ---------: | ----: |
| Scanned source files / runtime and tool entries  |   957 / 19 |   957 / 19 | 0 / 0 |
| Recorded local module edges                      |      2,809 |      2,801 |    −8 |
| All function/test-body spans                     |     18,082 |     17,979 |  −103 |
| Files ≥2,000 production lines                    |         19 |         19 |     0 |
| Functions ≥200 lines                             |        173 |        171 |    −2 |
| Tests ≥250 lines                                 |         17 |         17 |     0 |
| Traits ≥40 required methods / traits inventoried |     1 / 12 |     1 / 12 | 0 / 0 |
| Churn paths / co-change pairs above cutoff       | 93 / 3,133 | 93 / 3,133 | 0 / 0 |
| Generated exclusions / named hypotheses          |    48 / 20 |    48 / 20 | 0 / 0 |
| All discovery rows                               |      3,504 |      3,502 |    −2 |
| Rust unsafe/allow/panic-family site rows         |     20,976 |     20,985 |    +9 |
| Rust source doc-gap candidates                   |      7,089 |      7,091 |    +2 |

The additional site rows are seven test `assert_eq!` and two test `.unwrap()` occurrences. Production counts did not change: 56 `unsafe` tokens, 85 lint allows and three explicit `panic!` sites; other panic-capable calls and assertions are listed separately. The additional doc candidates are `pub(super)` helpers `open` and `attachment` in `routes/staged_download.rs`, not newly exported public APIs. All nine crate-root candidates remain. These are source classifications, not a reachability or safety proof. [Sites](https://github.com/Artificial-Source/Junban/blob/72424dc68808c36c0abe8159ef38b7df6a38a77c/goals/rust-rewrite/evidence/codebase-audit/after/rust-sites.tsv) · [doc candidates](https://github.com/Artificial-Source/Junban/blob/72424dc68808c36c0abe8159ef38b7df6a38a77c/goals/rust-rewrite/evidence/codebase-audit/after/rust-doc-gaps.tsv) · [trait counts](https://github.com/Artificial-Source/Junban/blob/72424dc68808c36c0abe8159ef38b7df6a38a77c/goals/rust-rewrite/evidence/codebase-audit/after/traits.tsv).

## Measured feedback time

| One wall-clock observation per revision                   |        Before |         After | After minus before |
| --------------------------------------------------------- | ------------: | ------------: | -----------------: |
| Compile only the `junban_app` leaf with warm dependencies | 2.400917038 s | 2.336058061 s |     −0.064858977 s |
| Warm Cargo invocation of the exact service test           | 0.147594608 s | 0.143072035 s |     −0.004522573 s |

`python3 scripts/audit-shape/scan.py after` used the unchanged scanner, Python 3.14.4, Node v24.13.1 (scanner only), Rust 1.100.0 and the frozen single-job wrapper. A fresh private target was retained; no cache was purged. The scanner verified the host, wrapper, feature sets, commands and parser digest. Both builds reported only `junban_app` compiled in the timed step. Both test invocations ran `service::tests::service_keeps_repository_commit_subscription_alive_across_clones`: one passed, 72 filtered. **These two slightly shorter observations do not establish a speedup.** Queue time and warmup are excluded, OS page cache is uncontrolled, and no repeated-sample distribution was measured. This is not a release, memory or startup benchmark. [Before manifest](before/manifest.json) · [after manifest](after/manifest.json) · [raw deltas](after/delta.json).

## Decisions, not just threshold crossings

The original review covered **3,504 distinct before IDs**. The [371 non-co-change decisions](ledger/dispositions.tsv) include both IDs with no after match. The [co-change assessment](../audit-closeout.md#what-co-change-actually-measured) summarizes all 3,133 historical pairs; their full [archived decisions](https://github.com/Artificial-Source/Junban/blob/72424dc68808c36c0abe8159ef38b7df6a38a77c/goals/rust-rewrite/evidence/codebase-audit/ledger/dispositions.tsv) remain available by revision. There are no new after IDs. `fixed` means a demonstrated cost/defect was addressed (which can predate A1); `retained` means keep the boundary, test, historical signal or generated artifact for the stated reason; `exception` means the issue is **open**, not waived. Findings overlap: a test can trigger both span thresholds.

| Baseline family     |  Fixed |  Retained | Exception |     Total |
| ------------------- | -----: | --------: | --------: | --------: |
| File size           |      1 |        18 |         0 |        19 |
| Function span       |      4 |       168 |         1 |       173 |
| Test span           |      0 |        17 |         0 |        17 |
| Trait width         |      0 |         1 |         0 |         1 |
| Churn               |      0 |        93 |         0 |        93 |
| Co-change           |      0 |     3,133 |         0 |     3,133 |
| Generated exclusion |      3 |        43 |         2 |        48 |
| Named hypothesis    |     11 |         7 |         2 |        20 |
| **Total**           | **19** | **3,480** |     **5** | **3,504** |

- **History:** The window stayed frozen: 219 first-parent diffs, 930 handwritten files, cutoff 359 added/deleted lines and two joint commits. Each churn row names the largest contributing landing, its `+`/`−` counts and the current path status. For each co-change pair the review intersects its two commit sets and selects a smallest landing (ascending commit hash for ties). “Focused” means at most ten touched paths in the frozen cohort, not ten in the whole repository. This reproduces the [closeout sample](../audit-closeout.md#what-co-change-actually-measured): 2,794 pairs had no focused landing, 275 had one, 55 two, five three, three four, and one seven. That last pair is a Python native driver and its Windows UIA adapter: the seven focused edits crossed a real OS boundary. Changes to a DTO and its route, or to an implementation and its tests, likewise warrant inspecting the contract, not merging files to lower a historical score.
- **Interfaces and tests:** Keep the 118-required-method `Repository` and typed SQLite dispatch: duplicating a task and changing a paging cursor demonstrate both the repeated edits and the distinct time/ownership/transaction roles. Fix the duplicated fake defaults, staged download response and nine fixture-reopen recipes instead. In React, remove the unused owner, shortcut/routing indirection and duplicate scenarios; keep dirty-draft recovery, keyboard focus, stream cancellation/authorization and timeblocking's range/revision owner. All 17 oversized tests retain a named failure they guard, not just their length. [Rust](rust.md) · [renderer](renderer.md).
- **Generated/dependency boundary:** Retain derived declarations and copied WIT at their generators. The root frontend lock and two live guest JS locks were regenerated for admitted updates and a vulnerable downloader; the workspace Rust lock, signed registry and retained components were not rewritten. Three independent current npm audits and five standalone Rust license checks passed. Fresh TS guest WIT and runtime behavior were checked; fresh TS bytes differ from the retained signed payload. Artifact identity and distribution clearance are different decisions. [Dependency report](dependencies.md) · [retained digests](dependencies/retained-bytes.sha256) · [guest rebuilds](contributor/guest-rebuilds.tsv).

## Reproduce the inventory

From a full checkout with the public toolchain and locked pnpm install (`pnpm install --frozen-lockfile`), run the current scanner on the two clean source trees. No private wrapper, Cargo build or test is needed for the counts: the default only asks Cargo for workspace metadata. Use the original Git history, not a shallow clone; if the audit revisions are not yet in your clone, fetch PR 39 (`git fetch origin refs/pull/39/head`). Output stays outside the repository.

```sh
out=$(mktemp -d)
window=b19608248ac82334f470f114e44ccb2ed490234c..78c6d1614525d5c13230d1bcec749b79f71ada15
git worktree add --detach "$out/rc" 78c6d1614525d5c13230d1bcec749b79f71ada15
git worktree add --detach "$out/audit" 7658f13cf17b3db3e5867de58e5cbf9fe10cfd1c
python3 scripts/audit-shape/scan.py before --source "$out/rc" --output "$out/results" --history "$window"
python3 scripts/audit-shape/scan.py after --source "$out/audit" --output "$out/results" --history "$window"
git worktree remove "$out/rc"
git worktree remove "$out/audit"
```

The 23 generated TSVs can be checked against `archived_tsv_sha256` in the two committed manifests (paths are relative to `$out/results`). The 24th digest, `ledger/dispositions.tsv`, identifies the original **review decisions**, not scanner output. New reports identify their own scanner and parser; the committed manifests still identify the original scanner and timing receipts. For another clean revision, select its checkout and history window instead. Add `--timings` only to collect a new cold-leaf/warm-test observation, or `--wrapper /path/to/limiter` to serialize Cargo. Neither a static replay nor new timings replace historical wall-clock evidence.

## Which checkout supplied the behavior evidence?

- **RC package evidence:** [PR #38's public attestation](https://github.com/Artificial-Source/Junban/pull/38#issuecomment-7385552795) identifies `78c6d16145`: [five native jobs](https://github.com/Artificial-Source/Junban/actions/runs/47140747317) built that head, whereas [13 ordinary checks](https://github.com/Artificial-Source/Junban/actions/runs/47140747438) ran on its synthetic merge `db9d42a191`. The five installer digests, unsigned provenance and update/placement checks belong to the RC, **not** to this after scan.
- **Contributor and audit-package trial:** Clean Linux and macOS journeys passed at `543b02a9ee`; on Windows a valid backup failed to replace the destination via CLI and Chromium. The [public package trial](https://github.com/Artificial-Source/Junban/actions/runs/47171205900) built and installed deb x64, DMGs Intel/ARM and NSIS x64/ARM64. The distinct build and independent-install digests are in [native-packages.tsv](contributor/native-packages.tsv). Successful installations do not erase the original Windows recovery failure or prove physical interaction. [Contributor results](contributor/README.md) · [CI changes and measured controls](contributor/ci.md).
- **Windows repair:** The [OS-error-5 diagnosis](https://github.com/Artificial-Source/Junban/actions/runs/47174352453/job/144496035446) isolated a flush on a read-only handle. The non-truncating write-capable flush went to both normal and recovery-only cutover. Exact repair `8fdbbfd78dbecf0cb4beb3b3a3bb69ffa0d6f8d9` passed [four named tests each on x64 and ARM64](https://github.com/Artificial-Source/Junban/actions/runs/47180769046); [x64 release CLI, Chromium and a recovery-only server](https://github.com/Artificial-Source/Junban/actions/runs/47180769046/job/144519094438) restored the donor task after restart and preserved the original invalid bytes. The integrated equivalent is `e3b1d75086`. These are [repair receipts](contributor/windows-restore.md), not new five-platform package or final-head CI passes.

## Still open before release

1. **Third-party source distribution — material hold.** The notice bundle identifies Piper and Kokoro eSpeak code/data and the signed TypeScript guest's Mozilla engine. Five verified archives and an installed notice are not a complete corresponding-source offer. Owner resolution is required; no distribution or waiver is authorized. [Objects, receipts and options](../audit-closeout.md#open-before-release-bundled-speech-assets).
2. **R4 read-only owner memory — historical exception, not PASS.** Twenty reads grew `memory.current` by 1.3593 MiB against 1.1391 MiB allowed. Charge-stock controls help explain the raw observation; they do not modify the gate or authorize a new protocol. [Owner attribution](../rc-performance/aaba4a721f/owner-attribution/README.md).
3. **Late toast — low, still open.** At 320×240 with Restore focused first, the later nudge clips part of its label. Other viewport, arrival-order and focus tests do not cover that state. [Recorded coordinates](../rc-screens/2b603c7a80/short-focus.json).
4. **Physical checks — not observed by A1.** Real session launch/login, OS consent, heard audio, spoken screen-reader output, and physical Hyprland screenshots/RAM confirmation remain itemized [in the ExecPlan](../../execplan.md#phase-8--thin-tauri-desktop-and-native-lifecycle). Hosted Windows, private compositors and installed package rehearsals do not substitute for an owner session. This release gate is separate from the five exception **rows** above.
