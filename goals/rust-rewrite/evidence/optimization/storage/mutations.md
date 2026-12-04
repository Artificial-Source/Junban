# Mutation diagnostics

On the 10k temporal fixture, the 250-source bulk exact reversal visited all **1,447** parent edges for **each of 250 roots**. The domain invariant already returns immediately when `parent_id` is absent: there is no edge to introduce a cycle. The draft skips the graph load in exactly that case, _after_ checking project, section and tag references. Non-root ancestry, missing parent conflicts, reminder snapshots and atomic rollback are unchanged. The raw baseline recorded 22.1 ms in this SELECT alone (it excludes the cost of decoding 361,750 pairs of typed UUIDs). Additionally, 1,500 identical task selects consumed 17.8 ms in preparation; 250 foreign-key-aware deletes took 12.8 ms in preparation. The 250-source completion prepared 500 identical task selects and 250 full-row updates; it was rewriting task tags and unrelated indexed columns to change status. These are SQLite diagnostic times, not end-to-end speed claims.

### Isolating the root-only change

The comparison arm is a release build of `d5537aa487` with **only** the five-line guard in `validate_task_refs`; it contains none of the catalog, retention, status-write or prepared-statement experiments. Each arm starts a fresh owner on a copy of the same 10k database, posts one 250-source completion and then one exact reversal. Correctness checks outside the HTTP timer compare materialized source/child state by source ID (schedule, title/description, status, rank, project/section/parent, reminders and ordered tags). Generated IDs, per-operation identifiers, revisions and write timestamps are not byte-equality claims. Reversal must restore all 250 original business rows and remove all 250 generated occurrences. There is a readback between completion and reversal in both arms.

The error-path regression gives a parentless source an inconsistent project/section scope in its saved before-image. Both keys exist, so foreign keys alone cannot detect the mismatch. Refusing reversal must preserve the current revision, completed source and generated successor. Non-root cycle checks are unchanged. A parentless mutation is not a whole-database scrub: it will no longer incidentally parse an unrelated corrupt live edge; backup and restore still validate the complete graph.

The old ancestry statement was already cached and used the covering parent index. More statement caching or another index would still decode unrelated edges. Caching a graph for the whole transaction introduces invalidation around mutable ancestry; an ancestor-only recursive CTE would change the non-root path. Neither is needed to prove a root has no outgoing parent edge.

Inputs in `$HOME/.cache/junban-overnight/OptStorage/`: `temporal10/junban.sqlite3` SHA-256 `effa3f300aeda80075356003516754abb38109b86778372105914203c8195513`; `temporal10/scale-seed-manifest.json` `efda80eb16060470ff6c67e85cb54cdf5407517832d75fc4461c7b1cc661e36f`; `journeys.py` `a5af386ba5c7bdf2279708b391f65cf0ae38803ce64905ae3970aa4505e7e2b3`. The measured command is `python3 journeys.py temporal10/junban.sqlite3 ./base-server ./parent-only-server --ops bulk_complete,bulk_uncomplete --pairs 7 --output temporal-parent-only.json`. These are individual HTTP operation samples, not the seven-request warm means used for list pages.

| 10k tasks / 250 recurring roots, HTTP ms | Baseline median [min,max] | Root guard median [min,max] | Paired delta median [min,max] | Faster |
| ---------------------------------------- | ------------------------: | --------------------------: | ----------------------------: | -----: |
| Completion (control)                     |    81.974 [80.428,94.197] |      80.648 [77.833,82.030] |       −3.927 [−13.549,+1.602] |    5/7 |
| Exact reversal                           | 148.103 [146.384,149.764] |      93.849 [91.611,95.256] |     −54.900 [−56.678,−51.127] |    7/7 |

The range of paired reversal differences does not cross zero; both independent arm ranges are also disjoint. Completion's ranges overlap: no completion performance claim. Expanded and restored source-linked digests were identical across all 14 processes. Raw `temporal-parent-only.json` SHA-256: `0c004987e421157b8c0cfcc29a24ceb400d97f5a7756d0d9981bce7ca039805d`; baseline/candidate binaries `9407effc50cc441c2f03da91d9222eeb838437b4f8caa0319a751034c765ef44` / `a809994f5b035a7184a7f306e2607c5ee502c074f4ab401c97fd1e2716d32c4e`.

Owner VmHWM medians at reversal were 22.76 vs 25.66 MiB; a similar difference was already present at completion (21.86 vs 24.61 MiB). Median within-process high-water increase from completion to reversal was 1.00 vs 1.04 MiB. Cause of the absolute difference is unproven; this is not a cgroup measurement or a memory improvement claim.

Other observed costs on the 100k persona:

| Journey                  | Hot spots on the parent                             | Interpretation                                                                                     |
| ------------------------ | --------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| Capture                  | event byte total 0.97 ms plus count 0.50 ms         | Scanning old JSON payloads on every mutation is unnecessary for a byte count.                      |
| 50 edits                 | commits 103.1 ms; byte total 43.5 ms; count 21.7 ms | Keep all 50 individual commits under the existing WAL/NORMAL policy; this is not a bulk operation. |
| 50 completions           | commits 512.0 ms; byte total 51.1 ms; count 28.3 ms | Timing varies with filesystem; use paired HTTP claims only.                                        |
| Board reorder (25 cards) | rank scan 22.3 ms, 504,418 VM steps                 | The visible section has 400 tasks but all 100k have a null parent.                                 |
| Board move               | existing max-rank scan 11.4 ms                      | The bound `IS ?` predicate can pick a very broad parent index on a root column.                    |
| Reminders                | commits 124.7 ms, event byte total 0.97 ms          | Lease/fence/claim updates are durable; no change to settlement or clocks.                          |

**Plan precision:** on SQLite 3.54.1 `EXPLAIN QUERY PLAN` of the original bound board statement chooses `idx_tasks_parent_sort`; expanding `IS ?1` to the literal `IS NULL` instead chooses `idx_tasks_section_sort`. The baseline `.trace` stores actual VM counters and timings, but its independently prepared expanded EQP text is diagnostic, not proof of a particular index for nullable predicates. Distinguish this from the unparameterized export sort. New diagnostic captures use `sqlite3_stmt_explain` on the original statement and retain its bindings. Do not add a blanket scope-index hint from a single fixture: a nested parent, a section column and an unsectioned project have different access paths.

Raw scratch SHA-256:

```
279207ad7e68723249dae3e8684adfdcefafe7f905efe59975b23c9decfa4604  base-edits-heavy.trace
6d2388a5756f2e52365cf77f2d6c56ad3ab52cee1fa9d86f8dc09bc8a73d58c1  base-edits-extreme.trace
292aa81eccf7eb0e7e6cc4cee3f89adf591158a636396aac74f701951d504a3c  base-edits-heavy.json
f1a54717c42aa66273c1c244b5293f76410b48ad9b77d3a7a99e268a6abdcc24  base-edits-extreme.json
6361099151fc9bff0a4df2627f1d5ac0308e694ff061192ad6e153331b741a77  temporal-base.trace
f802b126d3cc6b9463c2847412e9c5bae956cb802f5cd70a89b9b22e88242add  temporal-base.json
```

The status-write, retained-event and catalog experiments are not included in the recurrence candidate. Their diagnostics do not establish a product speedup.
