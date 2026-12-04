# Renderer findings

Source baseline `d5537aa48752b25c89774869b9fbe8e07ff9fa73`. A fresh headed Chromium 159 process and context navigated to the hosted heavy persona on loopback, using the real release server, pinned production assets and a copied workspace. Usable means the Quick Capture input *and* first completable task are enabled, sampled on the following animation frame; this is renderer-cold, not a cold OS/disk or server process. The first page contained 100 task rows. One baseline observation (420.6 ms) is diagnostic, not a median or evidence of a speedup.

| Initial Today resource | Encoded bytes |
|---|---:|
| Application JS | 598,731 |
| Shared JS | 253,835 |
| Module runtime JS | 1,116 |
| Stylesheet | 112,175 |
| Fonts | 0 |

A second bootstrap catalog request is real (79,087 bytes twice in the heavy trace). The initial read supports offline/startup usability; the post-`sync-state` read is fenced by the sampled epoch/revision. Dropping either or reusing an unversioned response could miss committed changes. In OptServer's independent 50-completion heavy trace there were 54 catalog reads (4,270,698 bytes) and 51 nudge reads (490,008 bytes). The view's project progress is authoritative, including unseen tasks and descendants. These are opportunities for a smaller versioned projection, not evidence that the reads can be suppressed.

The current list is paginated. Removing off-screen rows would also remove keyboard `j`/`k` targets, browser find-in-page results and task-detail previous/next navigation targets. No such change was accepted on the basis of row count alone.

Correctness results (independently exercised by TestUi, no performance claims): SearchModal had 3 failing cases on baseline and 4/4 passing on its fix; board cancellation had 1 failure on baseline and 4/4 passing on its fix. See `review.md` for reviewer disposition.

Raw evidence relative to `~/.cache/junban-overnight/`:
- `OptRenderer/baseline-discovery.jsonl` SHA-256 `433be18a0b2194c6ee02a60a84d50a15c62c67443f5322bcdf704c23a69be0f7`.
- `OptRenderer/base/.vite/manifest.json` SHA-256 `a8a798cdef65348e598ed00ac269082e8fe67acd4983aaf907af352a6c4b03ca`.
- `OptRenderer/environment.txt` SHA-256 `5572af4c475d9bb27617eca51b41a2dde57aad11b7b61da73e7b259761ac70a3` (runtime, lockfile and binary identities).
- `TestUi/unit-{base,fixed}.log`, `TestUi/board-{base,fixed}.log`: red/green regression logs.
- `OptServer/heavy-net/samples.jsonl`: independent completion request observations.
