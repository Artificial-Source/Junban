# Renderer findings

Source baseline `d5537aa48752b25c89774869b9fbe8e07ff9fa73`. A fresh headed Chromium 159 process and context navigated to the hosted heavy persona on loopback, using the real release server, pinned production assets and a copied workspace. Usable means the Quick Capture input _and_ first completable task are enabled, sampled on the following animation frame; this is renderer-cold, not a cold OS/disk or server process. The first page contained 100 task rows. One baseline observation (420.6 ms) is diagnostic, not a median or evidence of a speedup.

| Initial Today resource | Encoded bytes |
| ---------------------- | ------------: |
| Application JS         |       598,731 |
| Shared JS              |       253,835 |
| Module runtime JS      |         1,116 |
| Stylesheet             |       112,175 |
| Fonts                  |             0 |

A second bootstrap catalog request is real (79,087 bytes twice in the heavy trace). The initial read supports offline/startup usability; the post-`sync-state` read is fenced by the sampled epoch/revision. Dropping either or reusing an unversioned response could miss committed changes. In OptServer's independent 50-completion heavy trace there were 54 catalog reads (4,270,698 bytes) and 51 nudge reads (490,008 bytes). The view's project progress is authoritative, including unseen tasks and descendants. These are opportunities for a smaller versioned projection, not evidence that the reads can be suppressed.

The current list is paginated. Removing off-screen rows would also remove keyboard `j`/`k` targets, browser find-in-page results and task-detail previous/next navigation targets. No such change was accepted on the basis of row count alone.

Correctness results (independently exercised by TestUi, no performance claims): SearchModal had 3 failing cases on baseline and 4/4 passing on its fix; board cancellation had 1 failure on baseline and 4/4 passing on its fix. See `review.md` for reviewer disposition.

Raw evidence relative to `~/.cache/junban-overnight/`:

- `OptRenderer/baseline-discovery.jsonl` SHA-256 `433be18a0b2194c6ee02a60a84d50a15c62c67443f5322bcdf704c23a69be0f7`.
- `OptRenderer/base/.vite/manifest.json` SHA-256 `a8a798cdef65348e598ed00ac269082e8fe67acd4983aaf907af352a6c4b03ca`.
- `OptRenderer/environment.txt` SHA-256 `5572af4c475d9bb27617eca51b41a2dde57aad11b7b61da73e7b259761ac70a3` (runtime, lockfile and binary identities).
- `TestUi/unit-{base,fixed}.log`, `TestUi/board-{base,fixed}.log`: red/green regression logs.
- `OptServer/heavy-net/samples.jsonl`: independent completion request observations.

## Matched alternatives (none shipped)

Five alternating before/after pairs per engine and persona, fresh release browser and database copy per arm, same server and fixtures. Control: `557f268034`, without the separately accepted board correctness fix. Durations below include a second animation frame after the verified UI result: they are interaction proxies, not native INP. Brackets give the range of **paired** differences; negative is faster. Each cell is median control → candidate ms, then paired median Δ [min, max].

| Real journey / candidate                  | Heavy Chromium          | Heavy WebKitGTK         | Extreme Chromium        | Extreme WebKitGTK       |
| ----------------------------------------- | ----------------------- | ----------------------- | ----------------------- | ----------------------- |
| First Planner navigation / lazy Planner   | 161→838; +677 [669,696] | 290→529; +244 [227,255] | 155→847; +685 [666,704] | 299→545; +248 [242,320] |
| Load more / default short-date formatting | 103→94; +3 [−26,23]     | 196→188; −9 [−47,−8]    | 124→103; −21 [−39,−12]  | 208→200; −8 [−15,−2]    |
| Verified card move / ref + memoized cards | 191→195; +4 [−30,49]    | 590→562; −27 [−42,16]   | 374→401; +27 [−115,41]  | 735→737; −31 [−46,59]   |

- **Lazy Planner:** saves exactly 62,039 initial JS bytes (853,733→791,694), but does not reliably improve first usable Today and penalizes first Planner use in every pair. Extreme GTK cold direct Planner also regressed by 437 ms paired median [404,477]; warm revisit did not compensate. Reverted.
- **Short dates:** baseline Chrome profiling recorded 3,073 date labels / 142.2 ms cumulative in the journey. All 300 formatted dates matched across five locales/time zones in each engine; default options let engines avoid repeated formatter setup. The page-load improvement at scale was real, but heavy Chromium drag got worse in every pair (191→214 ms; paired +23 [1,56]). Real completion/typing results also varied. Not accepted under the no-regression rule.
- **Board memoization:** a fully loaded board was dragged by its native Move grip and the destination was verified. No engine/persona had a card-move gain exceeding the paired spread. Keep the cancellation correctness fix, not the memo.
- **React Profiler:** the profiled heavy Chromium journey had 72 commits, 3.2 ms median, 27.4 ms worst; `OverdueSection` accounted for 23.5 ms inclusive in the worst commit. The production profiling build is for attribution, not a comparable startup timing. CSS coverage reported 125,302 of 140,501 unminified bytes used on first Today. No font request and no measured case for blocking critical CSS on another network turn.
- **Frozen release checks:** 13/13 passed: real Search/Board functional cases; Today desktop/mobile, Board, Planner day/week screenshots; Today and Planner axe on desktop/mobile. No snapshots or thresholds changed.

SHA-256 under `~/.cache/junban-overnight/OptRenderer/`: `split-measure.jsonl` `adde960546190655ce787810e543ebd7ff42b00a279e0b3cb2ffec6bb5e4c292`; `dates-pairs.jsonl` `e46955d3d8e7a23441cccca17ed6bf809c81bd772eb46f29219131ce119c7a13`; `board-pairs.jsonl` `feafa9feb1f174ba50721043d3cf294e9114d53470d54e4844db533a12bc6148`; `profile-results.jsonl` `359dc2c4d8a79d3e2beff57d939200037d0b21b82d8f20a3c0e47d559e303f0a`; `visual-axe.log` `f61e837efd013f1e7d9684321b9305c5284c3cb12307ddb9a68086de9af82e4f`.
