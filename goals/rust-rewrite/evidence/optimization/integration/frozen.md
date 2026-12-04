# Frozen final gate results

**Not release-cleared.** An independently reviewed scheduler compared exactly `d5537aa48752b25c89774869b9fbe8e07ff9fa73` and `5204bff090940c04157037c5618784c9a602e309`. Both source trees were clean and detached; artifact hashes and process witnesses were checked. The run completed with exit 2. No other Junban workload was running or waiting at admission. Every independent launch alternated arm within its mode, including the attached and local-client submodes; persistent sequences stayed intact. Collection and exact grant order were complete (320 observed operations per arm). No failed launch was replaced.

## Hosted memory

Warm per-arm median, warm maximum and peak maximum are cgroup MiB. Absolute warm/peak limits are 24/32 MiB on every sample; a passing median cannot excuse a single miss. The signed median increase is compared with the larger of 20% of the parent median or 2 MiB.

| Mode (sample count per arm) | Baseline warm median / max / peak max | Final warm median / max / peak max | Median increase / review threshold (MiB) |
| --------------------------- | ------------------------------------: | ---------------------------------: | ---------------------------------------: |
| phase1 (5)                  |               9.730 / 27.754 / 28.020 |            9.883 / 10.223 / 10.430 |                           +0.152 / 2.000 |
| scale (3)                   |              17.809 / 18.281 / 18.281 |           17.832 / 17.879 / 18.211 |                           +0.023 / 3.562 |
| temporal (5)                |              18.684 / 19.203 / 20.730 |           18.707 / 18.828 / 20.719 |                           +0.023 / 3.737 |
| phase4 (3)                  |                7.219 / 7.965 / 26.934 |             7.988 / 7.992 / 27.891 |                           +0.770 / 2.000 |

**Base** failed Phase 1 on its first-launch warm value, 27.754 MiB; its 28.020 MiB peak was within budget. **Final** passed Phase 1, scale, temporal and Phase 4. All four relative growth rows were below their thresholds. Temporal p95 (baseline→final) nudges 20.86→21.33 ms, bulk recurring completion 75.45→88.05 ms, bulk uncomplete 152.08→108.20 ms; all eight temporal latency checks passed on both arms. This does not erase [the separately controlled cold first-launch finding](../event-stream/review.md) or the [three-way temporal attribution](attribution.md).

## Automation and conformance

Both arms passed four-surface HTTP/remote CLI/local CLI/MCP conformance, including matching state digests. CLI active-owner p95 was 47.72→37.13 ms, no-owner 118.26→104.30 ms; MCP create/get p95 3.62/0.40→3.67/0.37 ms, with lifecycle checks passing. Maximum attached MCP warm/peak was 9.76/10.07→9.74/9.99 MiB and local MCP 21.84/22.20→21.45/22.20 MiB. The raw **automation gate failed on both builds** due to relative owner growth. No disposition was applied.

| Check                    | Baseline (growth; allowed, MiB)                      | Final (growth; allowed, MiB)                       |
| ------------------------ | ---------------------------------------------------- | -------------------------------------------------- |
| Same-owner read-only CLI | +1.0312; 1.0945 — pass                               | +1.3164; 1.0588 — fail                             |
| MCP writes, samples 1–3  | +1.2187, +1.5938, +1.3321; 1.0000 each — three fails | +1.3789, +0.9140, +1.3789; 1.0000 each — two fails |

The earlier release candidate read-only row (+1.3593 MiB) was attributed separately to per-CPU memcg charge stock. That attribution must **not** be inferred for this measurement; owner decision remains open.

## Installed Linux budget

Private isolated GPU compositor, real installed debs, five alternating painted frame witnesses per arm, settled main tree (no Quick Capture): baseline 256.40 MB [256.00, 256.78], final 256.87 MB [256.16, 257.15]. **Both failed the 250.00 MB target**, all ten launches above it. Median launch-to-observed-render 2.464→2.499 s. Independent Xvfb diagnostic also exceeded the target (median 324.14→325.08 MB), but did not adjudicate GPU acceptance. Neither mode uses the operator’s physical display.

## Machine conditions

| Workload    | Arm   | Boundaries |       System I/O PSI |        Memory PSI |           CPU PSI |       Load, 1 min |     Swap in use, GiB |
| ----------- | ----- | ---------: | -------------------: | ----------------: | ----------------: | ----------------: | -------------------: |
| automation  | base  |         56 | 72.66 [70.64, 83.65] | 0.00 [0.00, 0.00] | 0.08 [0.00, 4.38] | 2.36 [2.20, 2.62] | 13.08 [13.08, 13.08] |
| automation  | final |         56 | 72.66 [70.64, 83.65] | 0.00 [0.00, 0.00] | 0.08 [0.00, 4.38] | 2.37 [2.20, 2.63] | 13.08 [13.08, 13.08] |
| conformance | base  |          8 | 61.88 [61.88, 67.53] | 0.00 [0.00, 0.00] | 0.99 [0.99, 1.54] | 3.60 [3.60, 3.79] | 13.06 [13.06, 13.06] |
| conformance | final |          8 | 63.85 [61.88, 67.53] | 0.00 [0.00, 0.00] | 1.16 [0.99, 1.54] | 3.70 [3.60, 3.79] | 13.06 [13.06, 13.06] |
| gpu         | base  |         12 | 65.93 [62.70, 80.48] | 0.00 [0.00, 0.00] | 0.98 [0.18, 1.00] | 3.36 [1.63, 3.79] | 13.07 [13.06, 13.07] |
| gpu         | final |         10 | 64.94 [62.10, 73.56] | 0.00 [0.00, 0.00] | 0.98 [0.65, 1.00] | 3.56 [2.02, 3.79] | 13.06 [13.06, 13.07] |
| phase1      | base  |         10 | 71.58 [70.97, 72.89] | 0.00 [0.00, 0.00] | 0.11 [0.00, 0.30] | 2.88 [2.72, 3.09] | 13.09 [13.09, 13.09] |
| phase1      | final |         10 | 71.82 [71.00, 73.45] | 0.00 [0.00, 0.00] | 0.09 [0.00, 0.22] | 2.92 [2.78, 3.09] | 13.09 [13.09, 13.09] |
| phase4      | base  |          6 | 74.48 [71.73, 74.68] | 0.00 [0.00, 0.00] | 0.00 [0.00, 0.00] | 2.31 [2.11, 2.47] | 13.08 [13.08, 13.08] |
| phase4      | final |          6 | 73.88 [70.92, 75.20] | 0.00 [0.00, 0.00] | 0.00 [0.00, 0.00] | 2.13 [2.10, 2.47] | 13.08 [13.08, 13.08] |
| scale       | base  |          6 | 73.17 [70.97, 74.10] | 0.00 [0.00, 0.00] | 0.32 [0.27, 0.53] | 2.63 [2.60, 2.72] | 13.09 [13.09, 13.09] |
| scale       | final |          6 | 72.99 [72.71, 74.10] | 0.00 [0.00, 0.00] | 0.45 [0.22, 0.53] | 2.67 [2.58, 2.74] | 13.09 [13.09, 13.09] |
| temporal    | base  |         10 | 71.26 [70.43, 75.99] | 0.00 [0.00, 0.18] | 0.01 [0.00, 0.18] | 2.38 [2.12, 2.41] | 13.08 [13.08, 13.09] |
| temporal    | final |         10 | 73.67 [70.62, 75.99] | 0.00 [0.00, 0.18] | 0.03 [0.00, 0.22] | 2.37 [2.26, 2.58] | 13.08 [13.08, 13.09] |
| x11         | base  |         14 | 73.67 [66.78, 89.88] | 0.00 [0.00, 0.00] | 0.00 [0.00, 0.09] | 2.69 [1.60, 3.03] | 13.08 [13.07, 13.08] |
| x11         | final |         14 | 73.10 [66.78, 89.39] | 0.00 [0.00, 0.00] | 0.00 [0.00, 0.09] | 2.67 [1.89, 2.94] | 13.08 [13.07, 13.08] |

System PSI shows `some avg10` percentages at each begin/end, not application stall cost; distribution is median [min, max]. Swap is total minus free. Full per-boundary PSI, swap I/O, zram and load are retained by the scheduler; unrelated owner workloads were not stopped.

## Receipts

Local root: `~/.cache/junban-overnight/OptLead/frozen-final-paired/`. Exact-host SHA-256s (only `goals/**` evidence may change between the measured product and PR head):

- `result.json`: `30335a6fbb92421f6fe8c3c097bfaffeebb1d1f2aee7908fc57c38b54b1b308e`.
- `median-growth.json`: `c04da7b256fee43acc0a3f0ee3782eb72a9c1e0faf0c453fb2bb59db9b50fcf5`.
- `inputs.json`: `cf65c30612b69cc35d381cdd07a6c129fa634d1ae76e066f8f5b1e5c74b53bbf`.
- `admission.json`: `7cc33e76ac8844f7835a202e08b6ab7f0b23c24abb8b4bc39860f3c0e48a69ee`.
- `base-host.jsonl`: `889af7101eb91f82244d67d71b1f6b09788f98998456225cb39de2b7feb345d1`.
- `final-host.jsonl`: `e6ba77ae0b4cfb23fc53ca65003f7aa877a3ec6d6312afc67507fd2bae4fa48f`.
- `gpu-host.jsonl`: `85a52e0526e0efeb024e2a15fd87db2a55572daf2a3ca89c02d94b0ddba43976`.
- `base-gates/summary.json`: `047993d633ab76b452c06202db4cd82d88827d2211d2271ef25146c4fc2a2ba5`.
- `final-gates/summary.json`: `b927ac2eb7e717c70ebe4c704a6ebe26a106df7e1019ac8a1640d27bff85ea76`.
- `base-gates/automation.json`: `beac2919c89f55d8668a3ed5f06fc72efc80a74ec8865ba0b32a9962da0a9f96`.
- `final-gates/automation.json`: `1e8a88a25431481d0db3390f5c6994652f98b175a14cb61b41ec49747fff5a6b`.
- `base-conformance.json`: `c3a63b6f83b300bdd24c2ed5bcce80e219bccf7ffd7a752ee25645b177bb9b90`.
- `final-conformance.json`: `f253adf44b9c38da5da164acf9ece3158c27e7c407152504981446c5e50f551e`.
