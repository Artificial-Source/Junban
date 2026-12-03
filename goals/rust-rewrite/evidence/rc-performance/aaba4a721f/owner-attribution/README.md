# Open before release: read-only owner memory delta

**Decision: open exception, not R4 PASS.** Twenty read-only CLI calls grew the frozen owner's `memory.current` by **1.3593 MiB** against **1.1391 MiB** allowed. The raw test still fails. The separate durable-state decision explains only write-related outliers in its own run. A measurement artifact is suspected; a change to the protocol (for example, draining charge stock before sampling) is the owner's decision. No limit, production runtime or authoritative harness was changed to obtain a pass.

## What the frozen sample measured

On `aaba4a721f2429fc21a2635af606c7be25768962`, the [raw report](../automation-raw.json) contains one `junban-server` in the measured cgroup. The CLI is outside it. The owner went from 7.5938 to 8.9531 MiB. Anonymous memory grew **278,528 B**; file memory did not change; kernel memory grew 4,096 B; DB + SHM + WAL remained 2,002,944 B. The remaining **1.0898 MiB** is the change in `memory.current − (anon + file + kernel + sock)`. This residual is a diagnostic, not a replacement metric. The [separate run](../automation-disposition.json) cannot explain it by SQLite growth. The [Phase 5 raw row](../../../phase-5-automation-owner-delta-raw.json) also failed read-only growth (+1.5234 vs 1.0000 MiB); its [later run](../../../phase-5-automation-bench.json) measured +0.9570 MiB.

## Does it grow with calls?

Each [Phase 8](owner-p8.json), [Wave 4](owner-w4.json) and [RC](owner-aaba.json) diagnostic used three separate 100-task profiles, matched native CLI/server binaries and real read-only CLI calls. Record baseline after seeding, checking status and settling; compare after 20 and 60 reads with the same settle. Validate complete pages, unchanged revision and SQLite files, exclusive lock, process memory and cgroup components. The earlier native builds had the same crates, lock, contract, toolchain and Cargo configuration as `d57404d18f2bdd52f72edb94680395c8c227e496` and `a5200a362eb7d267dd87f02c8e192abef1cc17e9`. Actual binary hashes are in the JSON records.

Median anonymous growth over the first 20 calls was 0.2852 MiB (Phase 8), 0.2969 MiB (Wave 4) and 0.3086 MiB (RC). Over the next **40 calls** the maximum was respectively 0, 0.0312 and **0.0039 MiB**. File memory did not grow. The [separate allocator observation](owner-heap.json) saw +324 KiB resident at 20 calls, no further growth at 60, and 228 KiB reclaimable. The bounded samples do not show a growing product cache or establish a particular SQLite cache as the source.

## Accounting control, not a gate rerun

[Separate disposable cgroups](owner-stock.json) distinguished cached kernel charges from resident pages. After the 20 reads, one unit fell from 9.2617 to 7.8242 MiB in two idle seconds. Draining its per-CPU charge stock reduced it to 7.1289 MiB with no page eviction, swap, or change in anon/file/kernel residency. Two other controls did evict 45 and 46 pages; those bytes are not counted as unused charges. The kernel's [`memory_high_write` and `drain_all_stock`](https://github.com/torvalds/linux/blob/v7.0/mm/memcontrol.c) explain why `memory.current` can change without equivalent resident changes. No drain, CPU pinning or allocator trim was performed on a gate sample. No product change is warranted by these measurements; they do not waive the original raw failure.
