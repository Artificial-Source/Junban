# Heavy hosted requests

Real headed Chromium, one full heavy Today/capture/search/Upcoming/project/250-card board drag and fifty completions, local HTTP. This is a diagnostic request inventory, not a paired latency claim. Same immutable seed as [profile](profile.md); owner binary `e2113acb7447956d52ed1f5e0d845d8b3bd3789b789a9e2cf46db6453baa21be`. The shared journey runner collects browser request→completion wall time, status and response-body bytes; query and record IDs are redacted. For large counts p95 is nearest-rank; with one observation it is the observation. Requests overlap; do not sum latencies. API path prefix `/api/v1` omitted.

| Method/path                                  | Count | Status | p50 / p95 ms | Median / sum bytes |
| -------------------------------------------- | ----: | -----: | -----------: | -----------------: |
| GET catalog                                  |    54 |    200 |  36.4 / 48.5 | 79,087 / 4,270,698 |
| GET nudges                                   |    51 |    200 |  17.1 / 37.6 |    9,608 / 490,008 |
| GET plugins/contributions                    |     3 |    200 | 25.2 / 156.2 |      1,957 / 5,871 |
| GET settings                                 |     2 |    200 |  16.6 / 19.2 |      2,218 / 4,436 |
| GET sync-state                               |     1 |    200 |         18.9 |                 69 |
| GET tasks                                    |    59 |    200 |  11.2 / 34.5 | 43,066 / 2,467,158 |
| POST parse/quick-entry                       |     1 |    200 |         69.9 |                106 |
| POST plugins/pomodoro/surfaces/status/render |     2 |    200 |  18.4 / 27.1 |        703 / 1,406 |
| POST reminders/claim                         |     1 |    200 |         64.1 |                 16 |
| POST reminders/lease                         |     1 |    200 |         34.1 |                145 |
| POST reminders/owner-lost                    |     1 |    200 |         21.2 |                 12 |
| POST tasks                                   |     1 |    201 |        120.8 |                696 |
| POST tasks/:id/complete                      |    50 |    200 |  24.5 / 36.5 |       862 / 44,316 |
| POST tasks/:id/move                          |     1 |    200 |          2.8 |                354 |

Three further authenticated GETs stayed open with HTTP 200: `events`, `reminders/events`, `plugins/contributions/events`. A finite response length or completion latency is not defined for an open stream. Cross-tab connection starvation has separate transport ownership. Static requests: shell 959 bytes/9.6 ms; main 152,270/19.4; runtime 627/7.6; shared JS 78,542/13.4; CSS 18,237/6.3; apple icon 12,749/2.4; logo 613/4.1; favicon six fetches totaling 1,431 bytes (p50 6.6 ms). [Matched static comparison](static.md).

Two initial catalogs/settings/plugin snapshots are present in baseline Chromium as well (OptRenderer `baseline-discovery.jsonl`): initial usable bootstrap and authoritative epoch-fenced resync. Do not drop the authoritative fetch across restores. Separate from those, 48 of 51 Nudge reads occurred while completing 50 tasks. Per-mutation catalog/task/Nudge refetching was handed to the renderer owner, and catalog query work to storage; no API shape or authentication change in this slice. Task-list bounds and omitted optional fields were retained. Blanket compression of private dynamic responses adds per-request CPU/memory and was not needed for the proven static win.

**Real data surface**, separate from the browser: five parent runs median JSON export 4,472 ms / 4,113,200 bytes; backup 2,965 ms / 76,935,476 bytes; restore 4,475 ms. Candidate diagnostic 4,574 / 3,004 / 4,545 ms, same transfer sizes. Restore consumes the backup (not another response the size of that body). Do not interpret a single sample as a speedup.

**Staged reader negative control:** compared candidate's 4 KiB default against bounded 64 KiB, five AB/BA pairs over fresh heavy owners; three exports and three backups per process, parsed all 25,000 tasks and verified backup blob SHA/manifest. Median export body transfer 10.43 → 2.63 ms, but full request 4,703 → 4,640 ms (paired differences −207…+24 ms). Backup body 227.32 → 84.28 ms, but full request 3,144 → 6,848 ms (paired −181…+5,838). Most time elapsed _before_ headers, outside changed code; no causal explanation for staging variability. Keep the default. No additional permanent buffer or attachment schema change.

**Serialization control:** on the parent only, `/profile` and `/catalog` perform the same catalog read; their representations are 16 and 79,087 bytes respectively. Five independent process runs, ten alternating warm request pairs each. Median paired catalog-minus-profile cost was +0.45 ms across processes (range −0.58…+0.62 ms), including conversion, JSON and transmission; not an isolated serializer timing. No serializer rewrite justified; remove unnecessary data access instead. On light/extreme profiles the targeted `/profile` lookup medians across five process pairs were 0.403→0.149 ms and 80.987→0.192 ms respectively.

Raw under `~/.cache/junban-overnight/OptServer`: `heavy-net/samples.jsonl` SHA-256 `7bcaf3097069d1e5f6ac11c12baed85e0bfd0433a68feb07c4bc42aa4685ba42`, `transfers.json` `777c2666212ceeca22e069ee5069362ffab7819d98e56226eadd90c796955773`, `serialize.json` `53584aab0e9210ffaa7d50b3defb5d0a2a726e11c0446dbf7a07c653506e5718`, `profile-light.json` `174c9b7b76cf6c16c7c439a41d6cfcdee00db1c1fed17a6adbfe6f466f4bf41a`, `profile-extreme.json` `9a9a3f9f2b184be0f121ac84b33ca24cf71fc4a169edabbfc3dd4339dbe2a2cb`. Parent data `../OptLead/before1/heavy-data/samples.jsonl`, SHA-256 `19bb2720ba14324f885a29b683b7b73a1133de0f2758939c1176865e3a46f1cf`.

Renderer disposition: the one catalog refresh per completed task carries authoritative project progress, which cannot always be derived from the event's snapshot (subtree, recurrence, and unloaded siblings). It is not evidence of two duplicate requests per write. Keep correctness; a revision/epoch-fenced compact progress projection or richer mutation event is a cross-contract design option. Nudge debouncing also changes freshness. Neither was implemented or counted as a gain here.

## Ten-minute hosted idle

One fresh Chromium Today tab, same heavy candidate; idle interval starts after a real task appears. There were 20 `POST reminders/lease/renew` responses (200, 2,896 bytes total, p50/p95 1.1/1.4 ms) and three `GET nudges` responses (200, 28,824 bytes, 16.2/17.5 ms); no idle task, catalog or settings polls. Lease renewals preserve delivery ownership; do not remove them as duplicate reads. All three preexisting SSE requests stayed open; response headers arrived at 21.6 ms for tasks, 9.0 ms for reminder wakes and 24.5 ms for plugin contributions. CDP observed 520/615/546 data bytes respectively (40/41/41 chunks) over the observation, not a finite whole-stream size or a count of product events. Raw `idle.json` SHA-256 `e535d35dc902e492d27d7aaeef840c549b8ea281296062331de88695e1d147b0`. This is the diagnostic pre-EventStream transport; repeat integrated changes separately.
