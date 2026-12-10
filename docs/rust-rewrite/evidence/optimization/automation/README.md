# Cold CLI and persistent MCP on a heavy profile

These are automation measurements, not a substitute for any release gate. Baseline: `d5537aa48752b25c89774869b9fbe8e07ff9fa73`. Linux 7.0.0-44-generic, x86-64, i9-10850K (20 logical CPUs), rustc 1.100.0. Commands ran through `junban-heavy`; CLI, MCP and external owner used Cargo's locked, unmodified `release` profile. The attached owner binary is identical on both sides: measurements isolate the client, not an integrated server improvement.

## Workload

Each run copies the stopped `heavy/profile/` into a private directory. The workload has 5,000 pending tasks, 20,000 completed tasks, 80 projects, 300 tags, comments, recurrence, a reminder, Markdown attachment references and enabled Pomodoro. Seed 739, fixture date 2026-12-03, SQLite SHA-256 `21bd7ebf1032bff25d6a3f6ee5ef6fd16509f805bf79ebc2d471eb24771141b0`. All variants run the same adjacent `junban-plugin-host` (`ca0523c3d763fedaf22bd3ebd28fdbc1b28a87ac8a18005b22f4333e240e3fa2`). Credentials are private, temporary and never part of the seed or results.

- **Cold command** means a new OS process with normal warm filesystem caches, not a disk-cache flush. Time subprocess launch to clean exit with captured complete JSON from `junban --json --data-dir PROFILE task list --status pending --limit 100`. The attached 100-command script discovers and verifies the pinned owner on every invocation. The no-owner script uses a separate profile copy; each invocation must start and shut down its owner and release the lock. The first launch is **included** in the loop total, not representative of the median.
- **Persistent agent:** one real stdio initialization + `tools/list` on an explicit read/write file credential. Repeatedly list 100 pending tasks, search for `budget forecast` (50 hits), set priority on 25 exact IDs and read each back. Search IDs and ordering must match the baseline CLI result. All checks occur outside call timing; request/response framing and client decoding are included. Init/catalog discovery and warm tool calls are distinct.
- **Memory:** sample owner `smaps_rollup` separately from its cgroup. The heavy group includes the Rust plugin host, not the CLI driver or MCP. Read-only samples settle for two seconds before/after; revision, ordered result IDs and SQLite file sizes must be unchanged. The heavy result is not the 100-task, no-plugin R4 gate.

## Where the time went (baseline diagnostics)

One initial heavy run, **not speedup evidence**:

| Operation           | Count | p50 ms | p95 ms | Total s |
| ------------------- | ----: | -----: | -----: | ------: |
| Discovered CLI read |   100 |  46.34 |  64.56 |    4.84 |
| No-owner CLI read   |   100 | 335.67 | 375.90 |   37.57 |
| MCP list            |    12 |   5.30 |   5.83 |   0.064 |
| MCP search          |    12 |   3.53 |   4.39 |   0.044 |
| MCP bulk priority   |    12 |   6.56 |  42.61 |   0.214 |

MCP initialized in 23.06 ms; first catalog discovery took 19.45 ms. The first CLI on the pristine no-owner profile took 4.47 s. This is an API-only owner: hosted plugin startup is conditional on a web directory and does **not** explain that time. A size-1 task list still cost 43.15 ms vs 35.07 ms for pinned local `status` (eight-process stage probe, medians). An explicit, intentionally loopback HTTP target measured 12.30 / 3.71 ms respectively. This is an attribution control, **not** a proposed replacement for pinned discovery. `strace -f -c` on a separate 10,000-task probe counted one `connect` and twenty `clone3` calls per attached CLI; discovery already reuses the verified connection. Do not skip verification or reuse another process's authority to save a round trip.

The heavy owner RSS/PSS grew from 24.87/22.23 to 25.51/22.87 MiB, and private dirty from 6.04 to 6.33 MiB. Group current was 26.65 → 27.03 MiB, peak 32.09 MiB. These include an enabled plugin where indicated above and are not ordinary hosted budget comparisons. Separately the **unchanged Section A** of `scripts/check-phase5-automation-budget.py` on its own frozen dataset measured 9.1211 → 9.0000 MiB, signed −0.1211 MiB, absolute change 0.1211 vs 1.3682 MiB allowed. This standalone section does not clear a historical exception or establish full R4 acceptance.

Raw material below `$HOME/.cache/junban-overnight/OptAutomation/`: `heavy-pre.jsonl` SHA-256 `646c7c137a59f552374f8758172134ca4a488331eb2fef4bc5ac343e0192cf01`; `stage-probe.json` `05ff7abdbc947a9eee1e8feb20c2575eb9224e7e02a59dedddd70d5a3ec5571f`; `baseline-r4.json` `d4ba56d7c4917d3579e1c3a48dc995432902efef61f24bc721223f010b522e10`. `release-base/SHA256SUMS` identifies the baseline binaries.

## Compile the dispatch mapping, not the discovery schemas

The CLI formerly parsed the checked 539,756-byte OpenAPI document and built all 87 tools' input/output schemas just to execute one operation. `crates/junban-cli/build.rs` now compiles only IDs, methods, paths, parameter names and the idempotency-header bit, using the same exclusion/parser logic as discovery. Runtime policy, wrappers, validation, timeouts, credentials and transport stay shared. Only actual discovery expands the schemas. The runtime no longer leaks heap strings for static route fields. Cargo reuses the workspace's existing `serde_json` as a host build dependency; there is no generated file to update by hand.

Five alternating pairs (AB, BA, AB, BA, AB), each with 100 checked reads per mode per side. Values are medians **of run-level statistics**, with **min–max over runs**. Loop time sums spawn-to-exit latencies, excluding driver validation between processes.

| Metric                                   | Baseline median [range] | Compiled dispatch median [range] | Paired change median [range] |
| ---------------------------------------- | ----------------------: | -------------------------------: | ---------------------------: |
| Attached CLI p50, ms                     |    48.60 [48.02, 50.10] |             41.21 [40.12, 43.51] |         −7.39 [−8.44, −6.45] |
| Attached CLI p95, ms                     |    66.33 [58.73, 72.22] |             61.15 [43.12, 63.17] |        −9.05 [−15.61, −0.17] |
| Attached 100 commands, s                 |       5.05 [5.02, 5.31] |                4.30 [4.08, 4.64] |         −0.77 [−0.95, −0.57] |
| No-owner CLI p50, ms                     | 302.47 [286.63, 406.29] |          280.76 [277.90, 292.16] |      −19.69 [−122.90, −8.73] |
| No-owner CLI p95, ms                     | 406.57 [333.08, 519.60] |          323.97 [313.83, 372.15] |     −59.83 [−151.79, −19.25] |
| No-owner 100 commands, s                 |    33.70 [30.16, 41.96] |             29.87 [28.26, 40.77] |        −1.91 [−11.52, +7.07] |
| Heavy read-only group current delta, MiB |    +0.27 [−0.06, +0.70] |             +0.51 [+0.35, +0.97] |         +0.40 [−0.22, +0.71] |
| Heavy read-only owner PSS delta, MiB     |    +0.56 [+0.40, +0.66] |             +0.56 [+0.44, +0.63] |         +0.07 [−0.22, +0.16] |

**Claim:** the reproducible 100-command win is for the attached client. No-owner p50 improved in these runs, but profile startup varied: first reads spanned 0.29–11.79 s; the full no-owner loop did **not** consistently improve. `status` showed no reliable change. There is no owner-memory reduction claim: these clients talk to the same external owner. Frozen Section A measured 7.7656 → 7.8516 MiB for the new client (+0.0860; allowed 1.1648); neither this nor the baseline section failed the raw check. No charge draining, retries, threshold changes or write-workload disposition.

For `junban --json tools list`, the 87-tool, 609,004-byte stdout was byte-identical (SHA-256 `ebba666b9d8f275c4f5e934b2d2e265c7ddaa154619d136d64cf99121e8aa121`); the read/write-scoped MCP catalog's 75 canonical tool results also matched (`ada6343a42d0241cae48e76abff8eb2419d084661ea36c4b95d875211fa9e949`). An unconfirmed delete failed without removing the task; health and raw credential creation remained unknown tools. Release CLI size 45,986,552 → 45,965,432 bytes.

Reproduce on this fixture host (inside `junban-heavy`): `python3 journey.py dispatch.jsonl ../OptLead/personas/heavy/profile release-base dispatch --pairs 5 --n 100 --only cli`, from the scratch directory named above with an unused output name; for the unmodified read-only gate section: `python3 r4.py dispatch dispatch-r4.json`. Raw paired data: `dispatch.jsonl` SHA-256 `f105a9488346a719fa609b8f51a99dd8d7daa67f9996cd1f42bd6d3a11a3aaf3`; parity: `parity-dispatch.json` `478209ac03d29b64a2433aadb2e961fcbe96c3d4856091cd575998c18473fb94`. Matched release CLI binaries: `release-base/junban` `536473d13d4d05c12d62c30754e5fd8be0cd790a64e682d9da387063065a7c49`, `dispatch/junban` `7cfc8b7827ac645bd0a694d5917f11d60b1cc46887609f51032ac8c33f795831`.

Two no-owner launches on each side (first and repeat) returned byte-identical complete pages, revision 487, 100 pending tasks, identical order, then released the lock. Stdout SHA-256 `32376d9db27b63ee20e545cf43dacfe5c14153b229dc15bb12ee6886ffe2678a`; receipt `no-owner-parity.json` `56ae6de97da287f2304dd5779e51edc285ba2a48bbe90eab3c88fd13d638e558`.

The roughly 32 ms pinned-connection CPU cost is not catalog work. A diagnostic linked the same release `aws-lc-sys` archive and timed two 32-byte `RAND_bytes` draws per fresh process: **32.08 ms** median CPU for the first [31.45, 33.67], **0.0048 ms** for the second [0.0044, 0.0126], eight processes. This is consistent with the first-use cost in the socket trace; it is not an instruction-level attribution. No cryptography, entropy source, pin or credential policy was changed. `entropy-ms.txt` SHA-256 `5f881c5f272240015effcb959627f5125a7b25d4d7ccf48f0e865436cf159f6c`.

## Persistent MCP: exact size counter (rejected)

The adapter enforces a 2 MiB limit on the full serialized success result, including the duplicate text representation. We tried serializing arguments and results into a byte-counting writer instead of a disposable `Vec`. Five alternating heavy pairs used the **same setup CLI and external owner**, fresh private profiles, 20 genuine list/search/bulk rounds per session. Every bulk targeted 25 exact IDs, advanced the revision and was verified by 25 readbacks. Values are run-level p50 medians [min, max], milliseconds:

| Scoped tools/call       | Existing exact check | Count-only writer |        Paired change |
| ----------------------- | -------------------: | ----------------: | -------------------: |
| List, 100 pending tasks |    6.62 [6.25, 7.81] | 7.10 [6.22, 8.12] | −0.10 [−1.27, +1.87] |
| Search, 50 ordered hits |    4.72 [4.29, 5.25] | 5.03 [4.49, 5.32] | +0.11 [−0.16, +0.74] |
| Bulk priority, 25 tasks |    9.18 [7.43, 9.42] | 9.15 [8.89, 9.66] | +0.11 [−0.53, +2.22] |

The existing check's run-level p95 medians were 8.80, 6.26 and 14.60 ms respectively. The counter did not reliably improve call latency or MCP thread CPU time; settled private dirty memory moved by only −0.004 MiB (paired median). MCP PID PSS actually measured higher by +1.40 MiB; it is not allocator-only memory. The counter was removed. The result ceiling and request-time live authorization remain unchanged. Raw: `counting.jsonl`, SHA-256 `6ed5a5f9bd84826b536a6765b36dd3a5a951bcf39a516bf947381b0008e8aa3f`.

`cargo test --locked -p junban-cli -p junban-mcp --lib` passed (49 CLI and 25 MCP tests). The current 17-revision conformance corpus also passed across HTTP, explicit CLI, no-owner CLI and stdio MCP using the dispatch CLI and experimental count-only MCP; normalized digest `f953840d00548712f92c4f817ea993317b80577157fc1a33d0a03b8b338e846f`. This diagnostic was not an authoritative clean-head release run. Raw `conformance.json` SHA-256 `15a0e7b88adaf93f7beb2d554165d6f00f0da2eebfc17731b56b6182c3f673f0`.
