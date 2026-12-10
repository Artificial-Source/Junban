# SQLite journey profiles

Real authenticated loopback HTTP against release binaries. Fixture copies, binaries and private raw data: `$HOME/.cache/junban-overnight/OptStorage/`. The two parent traces cover SQLite statements in startup, Today, Upcoming, project, board, section, list, literal search hit/miss, tag, catalog, backup, JSON export, 50 individual completions, recurring completion/exact reversal and reminder lease/claim/settle. The linker diagnostic times preparation and actual VM steps, with run/row, sort and full-scan counters; these are not end-to-end A/B samples. It separately re-prepares `EXPLAIN QUERY PLAN` on expanded SQL for the first bindings. Unlike the counters, this plan text can differ from the parameterized plan (notably `IS ?` versus literal `IS NULL`). Durability and the v7 schema/catalog were not changed.

| Base bottleneck                                                |           Heavy (25k tasks) |    Extreme (100k tasks) |
| -------------------------------------------------------------- | --------------------------: | ----------------------: |
| Task page hydration                                            | 2 lookups per returned task |                    same |
| Backup SQLite VM runs (including subprograms)                  |                     103,979 |                 408,948 |
| Backup nullable-start key scans                                |         ~4.94M prefix steps | 78,373,412 prefix steps |
| End-to-end backup / JSON export (diagnostic, not speed claims) |       see `base-heavy.json` |       12.64 s / 60.64 s |
| Startup `integrity_check` / `foreign_key_check`                |            168.5 / 12.15 ms |         610.5 / 49.4 ms |

The task read candidate selects bounded rowids before hydration and reads tags once in stored insertion order. Five alternating AB/BA release process pairs on the light persona (200 open, 40 completed), median [min,max] ms, identical full decoded page hashes including revision, cursor and task contents:

| Route                   |              Before |               After |
| ----------------------- | ------------------: | ------------------: |
| Today                   | 2.994 [2.937,3.187] | 0.666 [0.548,0.718] |
| Upcoming                | 2.531 [2.510,2.614] | 0.579 [0.500,0.606] |
| Board                   | 0.746 [0.720,0.815] | 0.287 [0.242,0.298] |
| Tag                     | 0.635 [0.594,0.753] | 0.297 [0.287,0.317] |
| Literal miss (no claim) | 0.250 [0.212,0.269] | 0.249 [0.220,0.273] |

Seven alternating paired SQLite 3.54.1 runs: using the existing tag index to drive the ID selection rather than testing every task reduced tag selection median from 5.15 to 0.216 ms (heavy) and 23.76 to 0.98 ms (extreme). These published tags have nearly uniform frequencies; they are not a worst-case popular-tag test. A global rank index slowed a heavy literal miss from 14.7 to 28.7 ms and cost 1,170 pages. An index on `(status, rank)` could help Today but changes the frozen v7 exact backup catalog. Neither index is shipped. Global integrity and FK scans are required and were preserved. Do not compare heavy HTTP full-envelope hashes before Pomodoro contributions are ready: the real activation changes revision from 487 to 488 even between two runs of the same parent.

SHA-256:

```
5af4189a657bc46909c7ab7250360f425d2dd5618ecf1320cc5f4a82e2c11cb2  base-heavy.trace
ad3313cc5e6bf07d4458d71745561b93639be7473f44294cac61ecd4f488a2fc  base-extreme.trace
0a112ad2470ca5c40e76941e8ae8e6aa1a60300bef5db74e6a6455baf24c0bf2  base-heavy.json
e55cdf5a3c4f2103b81695da47ba3c2512614a1e9d2e1a9a058af7c6a6bc54b4  base-extreme.json
eb22db9eb490d1e1f1daf6812cad3fa8dd77860756586c1d94c0d4b1a0fe5330  reads-light.json
d5412e71f8eed5ea4f472b770471b3f749cb1f6c479e14a4b82cb90712cdf52d  planner-heavy.json
63dcce2e15660402ad27243c21f11b05c0e5ac563faa87d2171a5aa83e7370a7  planner-extreme.json
```

## Fenced heavy and extreme page control

The repeat did not strip the revision. Every complete response digest (including cursor, revision, order and task bodies) matched across five AB/BA pairs on each persona. Same page candidate and parent binary hashes as `review.md`. Median paired changes (after − before, ms; full range in brackets):

| Endpoint    |                   Heavy |                   Extreme |
| ----------- | ----------------------: | ------------------------: |
| Today       |  −2.459 [−2.927,−2.228] |    −2.817 [−7.744,−0.405] |
| Project     |  −2.648 [−3.048,−2.372] |    −2.308 [−2.882,−2.072] |
| Board       |  −2.851 [−4.068,−2.378] |    −2.595 [−2.656,−2.079] |
| Tag         | −9.078 [−11.879,−7.775] | −30.906 [−32.128,−27.263] |
| Search hit  |  −0.442 [−2.429,+1.076] |    +0.014 [−2.595,+0.756] |
| Search miss |  +0.350 [−2.026,+0.648] |    −0.899 [−1.794,+2.409] |

Extreme Upcoming and global list improved in four rather than all five pairs. No literal-search gain is claimed: a rare hit or miss still examines candidates under the existing substring/escape semantics. `fenced-heavy.json` SHA-256 `d95f67d49ebe99a35e85b4be71b6fbb4bfc7d426fca2172afafd8f9aa8578701`; `fenced-extreme.json` `0c8bb7d243d7b3d126837e3e18bca10022503d0803ee24516ae129a0ec1fe178`.
