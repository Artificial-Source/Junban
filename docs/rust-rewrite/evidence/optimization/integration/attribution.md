# Isolated transport and static-file comparisons

These comparisons isolate two decisions; they are **not** final before/after measurements for the whole application. See [the transport controls](../event-stream/review.md) for the shipped two-tab Save failure, signed-plugin and authority cases, follower polling, and equal-cold hosted memory comparison. Keep the original failed launches: a later full comparison is not a reason to discard an earlier failure.

## A single tab after restoring write availability

Each cell is five alternating pairs of independent release-owner and browser launches with a fresh copy of the same stopped profile. Base `99fd840b73`; candidate runtime `20bc1b2acd` (the later `29f8109800`/`42c8159671` labels only add evidence). All completed pairs had matching data witnesses. The table gives per-arm medians and the median [minimum, maximum] of the **paired** changes, not the difference of two medians. Smaller is faster.

| Profile / engine / observation                          |      Base | Candidate |             Paired change |
| ------------------------------------------------------- | --------: | --------: | ------------------------: |
| Heavy Chromium, capture                                 | 178.55 ms | 170.60 ms |  −9.03 [−54.79, −2.27] ms |
| Heavy Chromium, visible search result                   | 443.30 ms | 460.14 ms | +16.84 [+2.69, +65.02] ms |
| Heavy Chromium, first usable Today                      | 590.03 ms | 573.99 ms | −19.24 [−42.75, +3.63] ms |
| Heavy WebKitGTK, Upcoming                               | 473.47 ms | 493.22 ms | +16.40 [+4.72, +34.00] ms |
| Heavy WebKitGTK, board drag to successful move response | 601.07 ms | 581.04 ms | −24.15 [−37.55, −4.50] ms |
| Light Chromium, server PSS after the route/write loop   | 21.47 MiB | 22.54 MiB |  +1.01 [+0.62, +1.22] MiB |
| Light WebKitGTK, same checkpoint                        | 21.86 MiB | 22.42 MiB |  +0.59 [+0.34, +1.26] MiB |

Heavy Chromium search slowed in every pair. The one search request per launch returned HTTP 200 and 348 bytes in all ten: request-to-finish medians 5.497→5.628 ms, paired +0.131 [+0.044, +0.434] ms. That interval does not explain most of the visible delay. The journey also includes opening the search UI, filling the field, the unchanged 200 ms debounce, browser scheduling and rendering, which this comparison does not isolate. The light-profile timings in both engines and heavy 50-completion timing were mixed. The PSS rows are not frozen idle cgroup charges.

One original light GTK candidate timed out looking for the Search button after capture. The original partial GTK cohort was rejected; the light Chromium cohort from that run was already complete. A **fresh full five-pair** light GTK campaign with the same interactions passed, not a replacement of an individual slow or failing sample. AdvisorPerf recommends retaining the change to restore multi-tab Save/resolve/cancel, not as a general one-tab speedup or a leak-free finding.

Scratch receipts are under `~/.cache/junban-overnight/EventStream/`; SHA-256 of each `samples.jsonl`:

- `journey-paired/` (completed light Chromium, original partial GTK): `2eb2f469a08abe4399609cef363bd22a40a67fb6785cceabbff8bc1cc1705f02`; original failure log `25f67e399e8ffe8fe90efcce982d0e60732b70f1acf9f61f8c202e49378adbdd`.
- `paired-remainder-heavy-chromium/`: `bb6994d4f89f1706273883506e41a5cd7b6c5d85b4a2ad436451a30368962713`.
- `paired-remainder-heavy-webkit/`: `ef3e9071370beb0d9a200888635ce1346db3314bae2d90c4b0c542d4abbee327`.
- `paired-remainder-light-webkit/`: `92800aa42927444b725daae6f1cfd80657773a917aead3e7948f1bd0906fbf29`.

## Does serving precompressed assets account for the temporal miss?

Three exact, clean, detached source revisions; independently built release binaries; same standalone seeder and 93 byte-identical base renderer assets. Static adds five sidecars. Five interleaved temporal launches per arm, first launches included; same frozen sample routine, reducer and budgets. All 15 samples had one measured server process and clean teardown. The shared workload lock was held. CPU PSI `some avg10` was 0–0.28%, but system I/O PSI `some avg10` was 73.80–85.05%: **not proof of an I/O-idle host**. No cache drops or post-hoc removal of the first sample.

| Source                        | First (max) warm / peak MiB | Full warm range | Full peak range | Pooled p95 ms: nudges / bulk recurrence complete / uncomplete |
| ----------------------------- | --------------------------: | --------------: | --------------: | ------------------------------------------------------------: |
| Base `d5537aa487`             |           36.9141 / 38.3945 | 18.3633–36.9141 | 19.8672–38.3945 |                                     21.229 / 81.924 / 175.857 |
| Profile-only `1ee2cf2652`     |           37.4180 / 39.4883 | 18.1562–37.4180 | 19.8750–39.4883 |                                     20.742 / 79.368 / 154.032 |
| Profile + static `26230d767f` |           37.9219 / 39.4023 | 18.4258–37.9219 | 19.6797–39.4023 |                                     21.006 / 81.441 / 165.908 |

All three **failed** the absolute 24 MiB warm and 32 MiB peak limits on launch one only. All three passed every one of the eight latency budgets, including the three earlier candidate misses. Static minus profile-only paired deltas with full ranges: warm +0.504 [−0.973, +0.789] MiB; peak −0.086 [−1.152, +0.395] MiB; nudges +0.075 [−0.447, +1.048] ms; bulk complete +0.875 [−5.359, +7.883] ms; bulk uncomplete +1.705 [−7.133, +17.324] ms. The differences have mixed signs. There is a memory failure on the unmodified base; the earlier candidate latency failure did not reproduce in this matched comparison. This does not prove why either historical run failed. **Keep the disk-backed static change; do not call this a frozen-gate pass.**

Build manifest `~/.cache/junban-overnight/OptServer/temporal-prep.EraDOP/provenance.json` SHA-256 `80ddede9181862532159abc8078cfa44cb19c337081101e2b5e9a071033ac7fe`. Raw under `~/.cache/junban-overnight/OptLead/temporal-three-quiet/`:

- `sequence.jsonl`: `9d0dc0c23aff9a640671698bdb7e685217e5c6e37f88c4ccb37f743b8260c201`.
- `base.json`: `885ffedace9d7227f0c5af0bf5fd2c3cce57c240e4053da603f8777718cf75d5`.
- `profile.json`: `2e9b59477942e744f7c72cb142ddcdf4bd5945f9686aeb06ae416bfcbc78932f`.
- `static.json`: `f496271ae23d200368faed0394453d5664ac9b031d729a705768149e45349520`.
