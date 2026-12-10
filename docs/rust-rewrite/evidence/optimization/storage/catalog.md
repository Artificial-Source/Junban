# Catalog: measure the aggregate, not just the metadata lookups

The parent catalog loaded IDs, then fetched each project, section, tag and saved filter. Replacing those point lookups with ordered typed scans alone reduced the light median 0.448→0.314 ms. It did **not** establish a heavy/extreme catalog win: the independent five-pair full-envelope HTTP run gave heavy 13.070→11.918 ms (paired delta −1.163 [−7.038,+3.623]) and extreme 104.441→114.514 ms (+13.100 [−21.001,+19.781]). The dominant remaining query groups noncancelled tasks by project and computes completed/total. The parent plan reads in project/sort order and visits the task table for each status. Templates are absent from the shared personas and are not a measured speedup.

Seven alternating pairs on the actual 3.54.1 bundled engine, ms, medians only in this diagnostic ranking; each group/result was compared to the parent:

| Progress-query shape                                      | Light |  Heavy | Extreme |
| --------------------------------------------------------- | ----: | -----: | ------: |
| Original (`idx_tasks_project_sort` plus table rows)       | 0.051 |  8.034 |  69.081 |
| Completed and cancelled rowid sets, project covering scan | 0.082 |  8.283 |  24.576 |
| Two correlated status-index probes                        | 0.071 | 11.531 |  45.094 |
| Ordered assigned rowids then lookup                       | 0.071 |  8.460 |  38.559 |
| Status-filtered scan, group by project                    | 0.065 |  7.525 |  34.649 |

The persona distributions are 211/240, 21,486/25,000 and 85,872/100,000 assigned. An unconditional whole-table or whole-status scan can punish a predominantly unassigned Inbox even when few tasks affect progress. A scratch `(project_id,status)` covering index was fast (heavy 7.787→2.047 ms; extreme 68.776→8.618 ms), but changes the v7 restore-compatible catalog. No new on-disk index or materialized counters. Raw `catalogbench.json` SHA-256 `209ec2a857d03ab5a550a1a7f4c1ca881678f0cfeda716fb84cab49933e8aea1`; all per-arm samples and EQP shapes are there. HTTP raw hashes in `profile.md`.
