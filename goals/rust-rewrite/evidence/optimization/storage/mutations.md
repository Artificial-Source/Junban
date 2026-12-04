# Mutation diagnostics

On the 10k temporal fixture, the 250-source bulk exact reversal visited all **1,447** parent edges for **each of 250 roots**. The domain invariant already returns immediately when `parent_id` is absent: there is no edge to introduce a cycle. The draft skips the graph load in exactly that case, *after* checking project, section and tag references. Non-root ancestry, missing parent conflicts, reminder snapshots and atomic rollback are unchanged. The raw baseline recorded 22.1 ms in this SELECT alone (it excludes the cost of decoding 361,750 pairs of typed UUIDs). Additionally, 1,500 identical task selects consumed 17.8 ms in preparation; 250 foreign-key-aware deletes took 12.8 ms in preparation. The 250-source completion prepared 500 identical task selects and 250 full-row updates; it was rewriting task tags and unrelated indexed columns to change status. These are SQLite diagnostic times, not end-to-end speed claims.

Other observed costs on the 100k persona:

| Journey | Hot spots on the parent | Interpretation |
|---|---|---|
| Capture | event byte total 0.97 ms plus count 0.50 ms | Scanning old JSON payloads on every mutation is unnecessary for a byte count. |
| 50 edits | commits 103.1 ms; byte total 43.5 ms; count 21.7 ms | Keep all 50 individual commits under the existing WAL/NORMAL policy; this is not a bulk operation. |
| 50 completions | commits 512.0 ms; byte total 51.1 ms; count 28.3 ms | Timing varies with filesystem; use paired HTTP claims only. |
| Board reorder (25 cards) | rank scan 22.3 ms, 504,418 VM steps | The visible section has 400 tasks but all 100k have a null parent. |
| Board move | existing max-rank scan 11.4 ms | The bound `IS ?` predicate can pick a very broad parent index on a root column. |
| Reminders | commits 124.7 ms, event byte total 0.97 ms | Lease/fence/claim updates are durable; no change to settlement or clocks. |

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
