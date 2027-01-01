# Integrated release comparison

Compare [864593b](https://github.com/Artificial-Source/Junban/commit/864593b9cb5b6b01b3e611a6b0686f5ecd4dc583) with [ca2cdf0](https://github.com/Artificial-Source/Junban/commit/ca2cdf035064c9e7793009c2f18d23b13ac9b9cd) using the same [original stopped profiles, checksums and alternating protocol](measurements.md#protocol). This run includes the reviewed dependency and live-view changes. Separate the results from the earlier comparison against 95ac2ce. Other changes in each build prevent attributing all differences to SQLite.

Use the release builds after all competing compilers and test jobs stop. For each table the values are medians with [minimum, maximum]. Take differences within pairs as candidate minus main. Use five alternating pairs for each persona and surface. The repository product cost script has its own three observations and deterministic graph measurements. Browser times include the harness waits. The HTTP and PID diagnostics and the product cost script supplement the repository journeys.

## Decision

Retain the SQLite optimizations for draft review in #145. Hold integrated latency acceptance for [#153](https://github.com/Artificial-Source/Junban/issues/153). The review does not clear hosted memory, platform or release gates.

- **Workloads.** The profile anchor is 2026-12-29. The observation day was 2027-01-01. The final 120 primary launches, 10 extra heavy Chromium launches, 30 HTTP diagnostic launches and 10 fresh-owner launches completed. No paired sample was dropped or retried. Before and after hashes matched. The earlier 95ac2ce comparison is [reported separately](measurements.md).
- **Storage.** All ten final heavy and extreme late-page differences and all ten conditional title edit differences were negative. For 100,000 tasks, the late-page medians moved from 9.045 to 1.324 ms and edits from 4.812 to 3.860 ms. CPU time for the loop moved from 260 to 130 ms. The light profile had a slower median edit, with a paired change of +0.278 ms [−0.046, +0.410]. The standalone [query measurements](measurements.md#prepared-statement-diagnostics) isolate the reduction in SQLite work.
- **Resource costs.** Fresh health readiness had a mixed paired change of +3.143 ms [−18.376, +74.550]. Neither startup nor memory has a general speed or budget verdict. The initial gzip graph grew by 553 bytes. Optional and voice gzip changed by +15 and +2 bytes. The heavy readiness and WebKitGTK Today slowdowns seen on 95ac2ce were mixed on the final build.
- **Navigation.** Heavy Chromium Upcoming was slower in every pair of both cohorts. The paired medians were +65.10 and +63.19 ms. Board drag was slower in all five initial pairs, then mixed. Extreme Chromium Upcoming was faster in all five pairs. These are distinct workloads. Do not generalize gains from one view to the whole UI.
- **Backup.** Final extreme backup times varied in both directions. The median of paired changes was −146.67 ms [−679.75, +1,955.22]. The order of the marginal medians differs from the paired result. Keep the original slower sample set and replication visible.

## Unavailable acceptance and unpaired diagnostics

For main, 95ac2ce and ca2cdf0 the unchanged Phase 1 hosted command and Phase 5 automation budget both failed at systemd-run before producing usable cgroup evidence. The worker has no delegated user manager. The historical first-launch overrun remains unresolved under the frozen 24 MiB warm and 32 MiB peak limits.

Each Phase 5 diagnostic with `--skip-memory` reported `budget_passed=true` and `accepted=false`. These p95 observations are unpaired, from separate invocations. They warrant a controlled follow-up on a provisioned machine. Do not infer an accepted budget or an attributable regression from them.

| Revision | Active CLI ms | No-owner CLI ms | MCP create ms | MCP get ms |
| -------- | ------------- | --------------- | ------------- | ---------- |
| 864593b  | 65.81         | 92.07           | 3.66          | 2.13       |
| 95ac2ce  | 95.33         | 164.43          | 5.06          | 2.98       |
| ca2cdf0  | 125.71        | 221.10          | 11.47         | 3.42       |

## Fresh owner

Read private-process PSS from smaps_rollup and the process RSS high-water mark separately. Neither measures cgroup usage. Use the original cgroup protocol for the hosted memory decision.

| Metric         | Baseline                   | Candidate                  | Paired change              |
| -------------- | -------------------------- | -------------------------- | -------------------------- |
| health_ms      | 103.855 [102.889, 121.722] | 106.033 [103.346, 178.405] | 3.143 [-18.376, 74.550]    |
| idle_cpu_pct   | 0.000 [0.000, 0.000]       | 0.000 [0.000, 0.000]       | 0.000 [0.000, 0.000]       |
| idle_pss_MiB   | 16.521 [16.369, 17.032]    | 16.638 [16.161, 17.119]    | -0.090 [-0.871, 0.750]     |
| warm_pss_MiB   | 20.568 [20.454, 20.618]    | 20.435 [20.302, 20.748]    | -0.145 [-0.230, 0.180]     |
| peak_rss_MiB   | 21.375 [21.266, 21.430]    | 21.246 [21.113, 21.555]    | -0.145 [-0.230, 0.180]     |
| active_cpu_ms  | 240.000 [230.000, 460.000] | 270.000 [260.000, 380.000] | 20.000 [-150.000, 110.000] |
| active_cpu_pct | 66.315 [64.351, 68.336]    | 68.193 [65.201, 72.032]    | 0.953 [-1.115, 7.681]      |
| static_read_ms | 0.494 [0.422, 0.676]       | 0.505 [0.419, 1.121]       | 0.043 [-0.193, 0.644]      |
| create_ms      | 1.213 [1.116, 1.290]       | 1.255 [1.125, 1.408]       | 0.025 [-0.165, 0.292]      |
| list_ms        | 0.924 [0.818, 0.990]       | 0.875 [0.833, 1.034]       | 0.015 [-0.117, 0.060]      |
| replace_ms     | 1.331 [1.104, 2.615]       | 1.356 [1.139, 1.468]       | -0.043 [-1.476, 0.252]     |
| complete_ms    | 1.436 [1.344, 2.177]       | 1.276 [1.199, 1.621]       | -0.162 [-0.901, 0.265]     |
| uncomplete_ms  | 1.429 [1.355, 2.518]       | 1.398 [1.304, 1.668]       | 0.023 [-1.214, 0.276]      |
| delete_ms      | 1.357 [1.316, 2.771]       | 1.276 [1.257, 1.489]       | -0.080 [-1.514, 0.166]     |

## Hosted request diagnostics

Use the same 20-row pages, 90% cursor and conditional edits as in the [earlier cohorts](measurements.md#http-diagnostics).

| Persona | Metric            | Base                          | Candidate                     | Paired difference            |
| ------- | ----------------- | ----------------------------- | ----------------------------- | ---------------------------- |
| light   | after_pss_MiB     | 19.798 [19.544, 20.106]       | 20.017 [19.735, 20.188]       | 0.156 [-0.086, 0.223]        |
| light   | first_ms          | 0.740 [0.698, 0.956]          | 0.900 [0.724, 1.141]          | 0.124 [-0.014, 0.276]        |
| light   | health_ms         | 77.949 [77.476, 165.423]      | 78.020 [77.470, 198.748]      | 0.544 [-87.404, 120.435]     |
| light   | late_ms           | 0.875 [0.862, 1.076]          | 0.944 [0.856, 1.050]          | 0.082 [-0.161, 0.106]        |
| light   | loop_cpu_ms       | 40.000 [40.000, 50.000]       | 50.000 [40.000, 60.000]       | 10.000 [-10.000, 20.000]     |
| light   | loop_pct_one_core | 59.120 [47.747, 66.243]       | 62.359 [56.214, 86.710]       | 9.385 [-10.029, 22.632]      |
| light   | loop_wall_ms      | 75.480 [62.424, 83.776]       | 71.157 [63.159, 99.860]       | 4.672 [-20.617, 32.201]      |
| light   | patch_ms          | 1.417 [1.289, 1.741]          | 1.652 [1.401, 1.878]          | 0.278 [-0.046, 0.410]        |
| light   | peak_RSS_MiB      | 20.609 [20.355, 20.918]       | 20.828 [20.547, 21.000]       | 0.156 [-0.086, 0.223]        |
| light   | ready_cpu_ms      | 50.000 [50.000, 140.000]      | 60.000 [50.000, 150.000]      | 10.000 [-90.000, 90.000]     |
| light   | ready_pss_MiB     | 17.599 [17.509, 17.657]       | 17.657 [17.306, 18.056]       | 0.148 [-0.352, 0.457]        |
| heavy   | after_pss_MiB     | 25.467 [24.971, 25.861]       | 25.627 [25.404, 25.857]       | 0.172 [-0.457, 0.656]        |
| heavy   | first_ms          | 1.163 [0.994, 1.251]          | 0.974 [0.787, 1.157]          | -0.093 [-0.376, -0.053]      |
| heavy   | health_ms         | 435.875 [380.662, 499.850]    | 380.835 [380.383, 384.192]    | -55.040 [-119.467, 3.530]    |
| heavy   | late_ms           | 3.092 [3.045, 3.258]          | 1.108 [0.947, 1.205]          | -2.059 [-2.141, -1.840]      |
| heavy   | loop_cpu_ms       | 120.000 [120.000, 130.000]    | 80.000 [70.000, 90.000]       | -40.000 [-50.000, -40.000]   |
| heavy   | loop_pct_one_core | 83.066 [77.907, 87.180]       | 75.226 [73.685, 80.434]       | -5.200 [-13.495, -0.326]     |
| heavy   | loop_wall_ms      | 151.809 [144.464, 154.030]    | 106.524 [90.228, 111.893]     | -40.547 [-63.801, -38.118]   |
| heavy   | patch_ms          | 2.664 [2.534, 2.697]          | 1.746 [1.688, 2.260]          | -0.902 [-0.976, -0.429]      |
| heavy   | peak_RSS_MiB      | 26.297 [25.801, 26.691]       | 26.457 [26.234, 26.688]       | 0.172 [-0.457, 0.656]        |
| heavy   | ready_cpu_ms      | 430.000 [390.000, 520.000]    | 390.000 [370.000, 400.000]    | -50.000 [-130.000, 10.000]   |
| heavy   | ready_pss_MiB     | 23.881 [23.494, 24.303]       | 23.943 [23.580, 24.209]       | 0.180 [-0.723, 0.449]        |
| extreme | after_pss_MiB     | 25.564 [25.373, 25.689]       | 25.561 [24.963, 25.830]       | -0.020 [-0.410, 0.258]       |
| extreme | first_ms          | 1.120 [0.995, 1.267]          | 1.091 [1.070, 1.140]          | -0.034 [-0.137, 0.096]       |
| extreme | health_ms         | 1119.105 [1039.227, 1173.211] | 1118.433 [1039.780, 1139.207] | 0.553 [-47.145, 18.846]      |
| extreme | late_ms           | 9.045 [8.890, 11.075]         | 1.324 [1.111, 1.483]          | -7.693 [-9.964, -7.408]      |
| extreme | loop_cpu_ms       | 260.000 [250.000, 280.000]    | 130.000 [130.000, 170.000]    | -120.000 [-150.000, -90.000] |
| extreme | loop_pct_one_core | 76.790 [74.582, 81.705]       | 70.979 [63.770, 74.555]       | -7.150 [-16.838, -0.385]     |
| extreme | loop_wall_ms      | 338.586 [310.141, 375.427]    | 197.028 [175.209, 239.506]    | -130.436 [-200.218, -99.893] |
| extreme | patch_ms          | 4.812 [4.484, 5.249]          | 3.860 [3.695, 4.079]          | -0.748 [-1.555, -0.705]      |
| extreme | peak_RSS_MiB      | 26.395 [26.203, 26.520]       | 26.391 [25.793, 26.660]       | -0.020 [-0.410, 0.258]       |
| extreme | ready_cpu_ms      | 1120.000 [1060.000, 1200.000] | 1140.000 [1050.000, 1180.000] | 0.000 [-40.000, 60.000]      |
| extreme | ready_pss_MiB     | 23.799 [23.725, 23.967]       | 23.979 [23.479, 24.209]       | 0.195 [-0.246, 0.379]        |

## HTTP, CLI and MCP

| Persona | Surface    | Metric              | 864593b9cb           | ca2cdf0350           | Paired change       |
| ------- | ---------- | ------------------- | -------------------- | -------------------- | ------------------- |
| light   | automation | api_miss (ms)       | 0.75 [0.64, 0.86]    | 0.70 [0.65, 0.87]    | 0.01 [-0.18, 0.18]  |
| light   | automation | api_project (ms)    | 0.92 [0.87, 1.10]    | 0.97 [0.86, 1.09]    | 0.06 [-0.15, 0.17]  |
| light   | automation | api_search (ms)     | 0.75 [0.67, 1.06]    | 0.78 [0.72, 1.02]    | 0.05 [-0.30, 0.27]  |
| light   | automation | api_today (ms)      | 1.52 [1.41, 1.80]    | 1.60 [1.36, 1.75]    | -0.03 [-0.19, 0.27] |
| light   | automation | cli_today (ms)      | 43.76 [41.71, 46.52] | 43.93 [43.23, 44.94] | -0.15 [-3.08, 3.23] |
| light   | automation | mcp_bulk_25 (ms)    | 9.07 [8.07, 12.63]   | 10.13 [7.85, 11.32]  | -0.06 [-2.50, 3.13] |
| light   | automation | mcp_initialize (ms) | 9.59 [8.49, 12.64]   | 11.36 [9.95, 11.94]  | 1.72 [-1.28, 3.44]  |
| light   | automation | mcp_list (ms)       | 2.69 [2.53, 2.82]    | 2.72 [2.41, 3.03]    | 0.03 [-0.41, 0.33]  |
| light   | automation | mcp_pss (MiB)       | 16.84 [16.81, 17.55] | 16.86 [16.86, 16.87] | 0.01 [-0.69, 0.06]  |
| light   | automation | mcp_search (ms)     | 1.19 [1.14, 1.35]    | 1.28 [1.17, 1.41]    | 0.00 [-0.13, 0.26]  |
| light   | automation | owner_pss (MiB)     | 20.97 [20.69, 21.31] | 21.06 [20.97, 21.18] | 0.09 [-0.13, 0.36]  |

| Persona | Surface    | Metric              | 864593b9cb           | ca2cdf0350           | Paired change       |
| ------- | ---------- | ------------------- | -------------------- | -------------------- | ------------------- |
| heavy   | automation | api_miss (ms)       | 7.49 [7.23, 7.62]    | 7.64 [7.09, 8.14]    | 0.41 [-0.44, 0.65]  |
| heavy   | automation | api_project (ms)    | 1.43 [1.25, 1.50]    | 1.42 [1.30, 1.62]    | 0.04 [-0.07, 0.20]  |
| heavy   | automation | api_search (ms)     | 7.20 [6.54, 7.68]    | 6.93 [6.67, 7.56]    | 0.10 [-1.01, 0.39]  |
| heavy   | automation | api_today (ms)      | 8.26 [8.01, 8.52]    | 8.61 [7.82, 9.03]    | 0.35 [-0.24, 0.59]  |
| heavy   | automation | cli_today (ms)      | 50.65 [50.45, 56.89] | 52.28 [50.79, 54.41] | 1.66 [-6.10, 3.75]  |
| heavy   | automation | mcp_bulk_25 (ms)    | 10.34 [8.19, 11.69]  | 8.56 [7.76, 12.14]   | -2.24 [-3.13, 3.96] |
| heavy   | automation | mcp_initialize (ms) | 9.56 [8.74, 9.72]    | 9.75 [8.60, 11.36]   | 0.63 [-0.93, 1.64]  |
| heavy   | automation | mcp_list (ms)       | 9.65 [9.44, 10.09]   | 9.78 [9.59, 10.77]   | 0.17 [-0.30, 1.23]  |
| heavy   | automation | mcp_pss (MiB)       | 17.68 [16.73, 17.81] | 16.87 [16.85, 17.07] | -0.66 [-0.84, 0.14] |
| heavy   | automation | mcp_search (ms)     | 7.52 [7.01, 7.93]    | 7.77 [7.34, 7.89]    | -0.01 [-0.18, 0.77] |
| heavy   | automation | owner_pss (MiB)     | 26.63 [26.37, 26.75] | 26.38 [25.96, 26.45] | -0.32 [-0.79, 0.09] |

| Persona | Surface    | Metric              | 864593b9cb           | ca2cdf0350           | Paired change        |
| ------- | ---------- | ------------------- | -------------------- | -------------------- | -------------------- |
| extreme | automation | api_miss (ms)       | 26.86 [26.54, 27.60] | 27.11 [25.76, 27.42] | -0.38 [-1.00, 0.74]  |
| extreme | automation | api_project (ms)    | 1.64 [1.39, 1.88]    | 1.62 [1.46, 1.83]    | -0.10 [-0.25, 0.44]  |
| extreme | automation | api_search (ms)     | 23.67 [22.73, 24.33] | 23.71 [23.34, 25.56] | 0.27 [-0.51, 1.23]   |
| extreme | automation | api_today (ms)      | 24.04 [23.80, 24.67] | 23.81 [23.62, 24.17] | -0.09 [-1.04, 0.12]  |
| extreme | automation | cli_today (ms)      | 67.40 [66.77, 68.16] | 69.00 [66.85, 70.28] | 2.23 [-1.31, 2.56]   |
| extreme | automation | mcp_bulk_25 (ms)    | 14.09 [12.30, 15.19] | 12.10 [10.62, 13.77] | -0.75 [-4.57, -0.20] |
| extreme | automation | mcp_initialize (ms) | 10.27 [9.31, 11.48]  | 11.39 [9.57, 26.44]  | 1.05 [-0.55, 16.76]  |
| extreme | automation | mcp_list (ms)       | 24.94 [23.31, 27.52] | 25.55 [24.82, 27.06] | 0.15 [-1.46, 2.23]   |
| extreme | automation | mcp_pss (MiB)       | 17.54 [16.95, 17.69] | 16.93 [16.79, 17.05] | -0.50 [-0.91, 0.02]  |
| extreme | automation | mcp_search (ms)     | 24.44 [24.23, 25.16] | 24.12 [23.85, 24.70] | -0.46 [-0.66, -0.19] |
| extreme | automation | owner_pss (MiB)     | 26.55 [26.03, 26.61] | 26.45 [26.27, 26.48] | -0.15 [-0.27, 0.42]  |

## Export, backup and restore

| Persona | Surface | Metric          | 864593b9cb              | ca2cdf0350              | Paired change         |
| ------- | ------- | --------------- | ----------------------- | ----------------------- | --------------------- |
| light   | data    | backup (ms)     | 89.82 [87.26, 202.62]   | 95.66 [87.66, 154.71]   | 2.84 [-102.93, 45.14] |
| light   | data    | export (ms)     | 6.81 [5.19, 9.48]       | 5.38 [4.87, 5.65]       | -1.27 [-4.61, 0.20]   |
| light   | data    | owner_pss (MiB) | 19.39 [19.27, 19.62]    | 19.63 [19.28, 19.83]    | 0.04 [-0.02, 0.38]    |
| light   | data    | restore (ms)    | 137.62 [126.23, 177.46] | 133.04 [126.34, 141.41] | -6.69 [-40.48, 6.81]  |

| Persona | Surface | Metric          | 864593b9cb                 | ca2cdf0350                 | Paired change             |
| ------- | ------- | --------------- | -------------------------- | -------------------------- | ------------------------- |
| heavy   | data    | backup (ms)     | 2611.36 [2475.39, 2781.82] | 2854.18 [2435.77, 3852.42] | 243.30 [-346.06, 1377.03] |
| heavy   | data    | export (ms)     | 283.49 [221.18, 361.06]    | 228.28 [223.98, 245.76]    | -40.41 [-115.29, 7.10]    |
| heavy   | data    | owner_pss (MiB) | 23.50 [23.14, 24.02]       | 23.33 [23.27, 23.99]       | -0.10 [-0.75, 0.33]       |
| heavy   | data    | restore (ms)    | 3482.57 [3320.33, 3693.76] | 3329.85 [3307.34, 3670.44] | -21.29 [-386.42, 350.11]  |

| Persona | Surface | Metric          | 864593b9cb                    | ca2cdf0350                    | Paired change              |
| ------- | ------- | --------------- | ----------------------------- | ----------------------------- | -------------------------- |
| extreme | data    | backup (ms)     | 7861.48 [7416.64, 8810.83]    | 7960.64 [7487.95, 9371.85]    | -146.67 [-679.75, 1955.22] |
| extreme | data    | export (ms)     | 1026.78 [1016.75, 1142.96]    | 1017.92 [927.77, 1117.49]     | -5.21 [-207.94, 99.54]     |
| extreme | data    | owner_pss (MiB) | 23.54 [23.17, 23.99]          | 23.57 [23.07, 23.75]          | -0.31 [-0.39, 0.40]        |
| extreme | data    | restore (ms)    | 10976.18 [10338.70, 11569.60] | 10211.19 [10052.56, 10616.81] | -551.88 [-1358.41, 22.67]  |

## Chromium

| Persona | Surface  | Metric                     | 864593b9cb                 | ca2cdf0350                 | Paired change             |
| ------- | -------- | -------------------------- | -------------------------- | -------------------------- | ------------------------- |
| light   | chromium | back_to_today (ms)         | 138.67 [114.70, 153.35]    | 167.36 [125.07, 169.71]    | 16.37 [-16.95, 52.66]     |
| light   | chromium | board (ms)                 | 92.97 [85.77, 194.46]      | 93.58 [83.92, 108.22]      | -9.05 [-100.88, 22.01]    |
| light   | chromium | board_drag_to_receipt (ms) | 143.15 [135.22, 198.68]    | 138.81 [121.90, 154.18]    | -4.34 [-76.78, 18.95]     |
| light   | chromium | capture (ms)               | 203.55 [162.52, 343.24]    | 197.17 [152.26, 273.95]    | -17.04 [-190.99, 70.40]   |
| light   | chromium | complete_50 (ms)           | 8439.21 [7891.99, 8830.57] | 8386.61 [8146.79, 9013.59] | 87.61 [-582.56, 574.39]   |
| light   | chromium | owner_pss (MiB)            | 22.10 [21.93, 22.33]       | 22.17 [22.10, 22.31]       | 0.12 [-0.15, 0.17]        |
| light   | chromium | owner_to_usable (ms)       | 586.89 [570.16, 842.57]    | 523.34 [485.97, 687.91]    | -100.92 [-311.48, 117.75] |
| light   | chromium | project (ms)               | 111.13 [105.93, 210.39]    | 106.44 [101.10, 109.29]    | -1.95 [-103.95, 3.36]     |
| light   | chromium | search (ms)                | 374.82 [366.70, 391.37]    | 430.37 [346.67, 624.07]    | 39.00 [-28.15, 235.05]    |
| light   | chromium | today (ms)                 | 465.03 [439.04, 603.64]    | 419.35 [381.57, 582.77]    | -73.94 [-153.12, 143.73]  |
| light   | chromium | upcoming (ms)              | 176.13 [165.19, 303.71]    | 187.31 [146.81, 244.45]    | -1.88 [-156.90, 68.31]    |

| Persona | Surface  | Metric                     | 864593b9cb                    | ca2cdf0350                    | Paired change               |
| ------- | -------- | -------------------------- | ----------------------------- | ----------------------------- | --------------------------- |
| heavy   | chromium | back_to_today (ms)         | 226.01 [160.68, 342.06]       | 367.23 [224.58, 509.02]       | 142.19 [-9.47, 166.96]      |
| heavy   | chromium | board (ms)                 | 183.27 [124.44, 208.91]       | 220.86 [149.94, 296.13]       | 37.60 [-13.03, 97.90]       |
| heavy   | chromium | board_drag_to_receipt (ms) | 189.87 [180.04, 430.72]       | 258.39 [188.73, 489.68]       | 58.97 [7.65, 187.99]        |
| heavy   | chromium | capture (ms)               | 374.33 [325.22, 596.69]       | 275.33 [203.02, 915.63]       | -49.89 [-375.98, 531.38]    |
| heavy   | chromium | complete_50 (ms)           | 15678.41 [14790.22, 23495.88] | 17815.81 [14886.25, 19872.43] | -792.15 [-3623.45, 3692.05] |
| heavy   | chromium | owner_pss (MiB)            | 32.82 [32.51, 34.29]          | 32.92 [32.42, 34.22]          | -0.00 [-1.37, 1.71]         |
| heavy   | chromium | owner_to_usable (ms)       | 1550.86 [1150.04, 1862.15]    | 1349.68 [1263.59, 2646.86]    | -287.26 [-512.48, 1496.82]  |
| heavy   | chromium | project (ms)               | 278.60 [196.22, 527.51]       | 308.96 [207.53, 375.72]       | 23.86 [-233.23, 173.45]     |
| heavy   | chromium | search (ms)                | 502.16 [416.13, 780.76]       | 574.01 [412.81, 729.70]       | 71.85 [-237.02, 288.07]     |
| heavy   | chromium | today (ms)                 | 1039.77 [671.16, 1071.94]     | 913.06 [708.56, 2105.37]      | -126.71 [-363.38, 1434.21]  |
| heavy   | chromium | upcoming (ms)              | 213.67 [201.21, 302.08]       | 347.31 [214.52, 551.07]       | 65.10 [13.31, 333.79]       |

| Persona | Surface  | Metric                     | 864593b9cb                    | ca2cdf0350                    | Paired change              |
| ------- | -------- | -------------------------- | ----------------------------- | ----------------------------- | -------------------------- |
| extreme | chromium | back_to_today (ms)         | 109.30 [83.15, 282.64]        | 100.35 [75.20, 134.68]        | -12.48 [-182.29, 33.90]    |
| extreme | chromium | board (ms)                 | 179.07 [151.74, 332.49]       | 173.95 [156.83, 197.65]       | 7.05 [-160.56, 45.91]      |
| extreme | chromium | board_drag_to_receipt (ms) | 204.09 [178.57, 321.02]       | 178.83 [173.07, 505.19]       | -9.37 [-143.06, 326.35]    |
| extreme | chromium | capture (ms)               | 361.95 [236.01, 1448.29]      | 286.58 [219.66, 313.40]       | -142.29 [-1144.78, 44.37]  |
| extreme | chromium | complete_50 (ms)           | 19731.92 [17876.28, 21085.62] | 18252.13 [16953.85, 18867.27] | -2218.35 [-2778.07, -4.78] |
| extreme | chromium | owner_pss (MiB)            | 39.10 [38.98, 39.39]          | 39.19 [38.77, 39.26]          | -0.08 [-0.33, 0.23]        |
| extreme | chromium | owner_to_usable (ms)       | 2499.25 [2371.11, 2996.20]    | 2557.93 [2269.27, 2664.79]    | -92.44 [-438.27, 134.36]   |
| extreme | chromium | project (ms)               | 299.70 [189.32, 684.88]       | 294.81 [249.01, 444.89]       | -20.27 [-390.07, 255.58]   |
| extreme | chromium | search (ms)                | 557.41 [430.92, 755.61]       | 581.52 [505.90, 716.80]       | 15.25 [-147.68, 160.63]    |
| extreme | chromium | today (ms)                 | 1382.73 [1282.15, 1574.81]    | 1361.12 [1176.89, 1463.86]    | -100.26 [-110.96, -14.11]  |
| extreme | chromium | upcoming (ms)              | 397.99 [319.24, 474.40]       | 284.16 [239.75, 324.99]       | -116.84 [-177.50, -37.00]  |

## WebKitGTK

| Persona | Surface | Metric                     | 864593b9cb                    | ca2cdf0350                    | Paired change               |
| ------- | ------- | -------------------------- | ----------------------------- | ----------------------------- | --------------------------- |
| light   | webkit  | back_to_today (ms)         | 524.51 [499.98, 680.61]       | 768.64 [489.23, 877.74]       | 182.32 [-76.49, 377.76]     |
| light   | webkit  | board (ms)                 | 340.61 [240.03, 439.90]       | 382.53 [237.49, 433.58]       | 41.91 [-51.58, 93.97]       |
| light   | webkit  | board_drag_to_receipt (ms) | 772.94 [751.19, 786.75]       | 817.30 [635.82, 1053.63]      | 44.36 [-125.69, 266.89]     |
| light   | webkit  | capture (ms)               | 313.04 [213.10, 361.40]       | 309.02 [251.26, 408.48]       | 18.74 [-61.78, 179.77]      |
| light   | webkit  | complete_50 (ms)           | 19139.68 [18358.17, 21264.70] | 19881.31 [17831.20, 20957.25] | -526.97 [-1216.04, 1817.57] |
| light   | webkit  | owner_pss (MiB)            | 22.11 [21.86, 22.18]          | 22.01 [21.85, 22.38]          | -0.02 [-0.18, 0.32]         |
| light   | webkit  | owner_to_usable (ms)       | 782.85 [678.49, 1369.82]      | 849.70 [670.48, 1155.62]      | 12.49 [-214.20, 226.09]     |
| light   | webkit  | project (ms)               | 187.69 [159.31, 335.50]       | 257.79 [163.96, 641.95]       | 6.63 [-77.71, 482.64]       |
| light   | webkit  | search (ms)                | 717.04 [680.86, 774.41]       | 709.65 [607.08, 847.43]       | -7.40 [-103.95, 146.55]     |
| light   | webkit  | today (ms)                 | 685.96 [599.06, 1237.45]      | 766.52 [583.72, 1028.22]      | -15.34 [-283.54, 225.15]    |
| light   | webkit  | upcoming (ms)              | 330.34 [250.63, 541.94]       | 321.35 [276.06, 461.22]       | 15.65 [-249.20, 190.20]     |

| Persona | Surface | Metric                     | 864593b9cb                    | ca2cdf0350                    | Paired change              |
| ------- | ------- | -------------------------- | ----------------------------- | ----------------------------- | -------------------------- |
| heavy   | webkit  | back_to_today (ms)         | 727.22 [664.77, 912.19]       | 689.51 [642.81, 976.86]       | -37.71 [-165.21, 268.09]   |
| heavy   | webkit  | board (ms)                 | 393.00 [270.05, 566.27]       | 411.33 [331.95, 562.62]       | 72.02 [-147.84, 169.62]    |
| heavy   | webkit  | board_drag_to_receipt (ms) | 792.49 [576.64, 918.62]       | 811.53 [636.31, 1049.98]      | -80.08 [-109.16, 473.35]   |
| heavy   | webkit  | capture (ms)               | 283.10 [171.97, 547.80]       | 290.74 [205.77, 329.66]       | -77.34 [-280.88, 120.37]   |
| heavy   | webkit  | complete_50 (ms)           | 23081.13 [21124.33, 32031.73] | 22895.55 [20556.93, 26269.61] | -1408.29 [-5762.12, 90.49] |
| heavy   | webkit  | owner_pss (MiB)            | 33.24 [32.54, 34.05]          | 33.21 [32.80, 34.06]          | 0.03 [-0.84, 1.23]         |
| heavy   | webkit  | owner_to_usable (ms)       | 1690.70 [1347.88, 2716.75]    | 1647.32 [1316.46, 2193.03]    | -31.42 [-523.72, 181.98]   |
| heavy   | webkit  | project (ms)               | 354.13 [319.29, 427.98]       | 300.36 [232.69, 341.23]       | -86.60 [-95.62, -15.20]    |
| heavy   | webkit  | search (ms)                | 777.31 [707.78, 943.41]       | 746.40 [698.55, 843.70]       | -61.93 [-99.71, 38.62]     |
| heavy   | webkit  | today (ms)                 | 1247.99 [961.43, 2279.75]     | 1231.80 [784.54, 1475.78]     | -16.19 [-898.51, 210.53]   |
| heavy   | webkit  | upcoming (ms)              | 378.23 [343.72, 789.71]       | 490.01 [378.34, 640.19]       | 76.38 [-396.63, 261.96]    |

| Persona | Surface | Metric                     | 864593b9cb                    | ca2cdf0350                    | Paired change                 |
| ------- | ------- | -------------------------- | ----------------------------- | ----------------------------- | ----------------------------- |
| extreme | webkit  | back_to_today (ms)         | 396.91 [249.42, 873.84]       | 410.93 [384.03, 575.82]       | 14.02 [-439.32, 257.61]       |
| extreme | webkit  | board (ms)                 | 503.14 [440.84, 680.43]       | 444.22 [284.63, 671.75]       | -8.47 [-395.80, 168.61]       |
| extreme | webkit  | board_drag_to_receipt (ms) | 764.81 [727.75, 1363.74]      | 765.31 [741.96, 1088.43]      | 0.50 [-621.79, 360.68]        |
| extreme | webkit  | capture (ms)               | 349.43 [215.07, 448.86]       | 364.79 [150.92, 530.95]       | -63.04 [-200.57, 315.88]      |
| extreme | webkit  | complete_50 (ms)           | 30328.45 [28851.44, 39593.74] | 35825.34 [26263.81, 42575.06] | -2317.92 [-2815.10, 13416.96] |
| extreme | webkit  | owner_pss (MiB)            | 39.17 [38.96, 46.19]          | 39.02 [38.49, 39.36]          | 0.06 [-7.70, 0.19]            |
| extreme | webkit  | owner_to_usable (ms)       | 2927.51 [2843.10, 3157.22]    | 2921.94 [2714.85, 3170.83]    | 0.43 [-224.22, 315.09]        |
| extreme | webkit  | project (ms)               | 452.32 [437.33, 535.25]       | 481.98 [372.14, 761.81]       | 44.65 [-80.69, 226.56]        |
| extreme | webkit  | search (ms)                | 883.80 [646.36, 918.64]       | 807.76 [691.98, 966.47]       | 6.94 [-110.87, 104.10]        |
| extreme | webkit  | today (ms)                 | 1773.76 [1567.64, 1921.78]    | 1581.77 [1460.51, 1838.18]    | -210.31 [-277.30, 64.42]      |
| extreme | webkit  | upcoming (ms)              | 442.09 [392.66, 584.89]       | 472.01 [321.98, 1023.47]      | 57.55 [-154.48, 438.59]       |

## Heavy Chromium replication

Repeat all ten launches because Upcoming and board drag were slower on all five initial pairs. The two cohorts are reported separately.

| Persona | Surface  | Metric                     | 864593b9cb                    | ca2cdf0350                    | Paired change              |
| ------- | -------- | -------------------------- | ----------------------------- | ----------------------------- | -------------------------- |
| heavy   | chromium | back_to_today (ms)         | 175.24 [159.38, 191.18]       | 188.21 [143.35, 254.32]       | 16.66 [-43.96, 79.08]      |
| heavy   | chromium | board (ms)                 | 169.23 [122.31, 181.55]       | 193.61 [156.29, 378.07]       | 17.08 [-1.67, 208.84]      |
| heavy   | chromium | board_drag_to_receipt (ms) | 185.82 [174.03, 299.35]       | 217.78 [165.45, 543.82]       | 17.34 [-133.90, 358.01]    |
| heavy   | chromium | capture (ms)               | 375.03 [214.17, 678.76]       | 325.19 [261.80, 613.69]       | -108.98 [-249.29, 353.21]  |
| heavy   | chromium | complete_50 (ms)           | 13009.53 [11592.96, 18677.76] | 14035.31 [12136.72, 15014.80] | 690.47 [-3662.96, 1025.79] |
| heavy   | chromium | owner_pss (MiB)            | 33.29 [32.14, 33.58]          | 33.20 [32.65, 34.12]          | -0.18 [-0.74, 1.07]        |
| heavy   | chromium | owner_to_usable (ms)       | 1105.14 [1032.05, 1964.81]    | 1393.80 [1012.54, 1701.05]    | 251.61 [-312.87, 399.36]   |
| heavy   | chromium | project (ms)               | 170.76 [149.28, 272.86]       | 176.74 [173.93, 481.81]       | 27.47 [-1.63, 208.95]      |
| heavy   | chromium | search (ms)                | 445.26 [421.16, 548.73]       | 522.87 [374.87, 601.97]       | 14.47 [-70.39, 80.37]      |
| heavy   | chromium | today (ms)                 | 644.38 [540.09, 1375.93]      | 920.03 [623.35, 1128.30]      | 225.76 [-293.30, 347.13]   |
| heavy   | chromium | upcoming (ms)              | 181.58 [178.54, 298.80]       | 244.78 [203.31, 523.91]       | 63.19 [24.16, 253.61]      |

## Supplemental Upcoming isolation

The 20 original heavy Chromium observations each contain one successful 43,329-byte task response during Upcoming and a favicon request. Time within the task request changed by +17.24 ms [−18.66, +30.42] and +0.66 ms [−3.46, +27.86] in the two cohorts. The first page in Upcoming does not use the cursor seek. The browser measure starts after Escape from search and includes link activation and Playwright visibility checks.

Run the unchanged Chromium journey on the same heavy input with five new alternating pairs for each diagnostic. The control uses 864593b binaries and assets. In the first table only dist comes from ca2cdf0. In the second only the release binaries come from ca2cdf0. These mixtures are diagnostic only. All 20 launches completed. Neither change alone reproduced the consistent shift. The paired medians were +1.64 ms [−13.93, +107.36] and −18.09 ms [−103.61, +326.14]. Keep the integrated signal open. A trace should separate click dispatch, the first task response, the heading and the first visible row.

| Persona | Surface  | Metric                     | Main                          | Candidate assets only         | Paired change               |
| ------- | -------- | -------------------------- | ----------------------------- | ----------------------------- | --------------------------- |
| heavy   | chromium | back_to_today (ms)         | 152.59 [96.67, 222.90]        | 182.15 [156.19, 234.31]       | 29.56 [-27.25, 76.03]       |
| heavy   | chromium | board (ms)                 | 246.51 [140.12, 398.50]       | 149.45 [111.06, 157.84]       | -96.37 [-249.05, 17.72]     |
| heavy   | chromium | board_drag_to_receipt (ms) | 189.27 [174.94, 298.88]       | 180.25 [170.13, 198.08]       | -8.04 [-118.64, 23.14]      |
| heavy   | chromium | capture (ms)               | 300.96 [209.63, 556.50]       | 495.25 [260.41, 600.98]       | 18.07 [-61.25, 391.35]      |
| heavy   | chromium | complete_50 (ms)           | 13927.88 [12386.66, 14886.74] | 12424.12 [12026.18, 13202.66] | -1367.90 [-2462.62, 480.27] |
| heavy   | chromium | owner_pss (MiB)            | 33.58 [32.73, 33.99]          | 34.06 [33.67, 34.29]          | 0.31 [-0.32, 1.33]          |
| heavy   | chromium | owner_to_usable (ms)       | 1369.81 [1128.45, 1623.25]    | 1175.57 [1034.44, 1489.88]    | -183.17 [-397.36, 47.13]    |
| heavy   | chromium | project (ms)               | 201.10 [168.89, 239.87]       | 231.90 [162.72, 314.49]       | 63.01 [-77.15, 97.43]       |
| heavy   | chromium | search (ms)                | 466.35 [436.73, 571.31]       | 526.39 [464.19, 634.01]       | 27.45 [-55.45, 167.66]      |
| heavy   | chromium | today (ms)                 | 852.34 [645.88, 1169.51]      | 743.77 [649.95, 813.06]       | -39.28 [-501.15, 97.89]     |
| heavy   | chromium | upcoming (ms)              | 208.39 [184.03, 232.22]       | 210.04 [183.98, 330.21]       | 1.64 [-13.93, 107.36]       |

| Persona | Surface  | Metric                     | Main                          | Candidate binaries only       | Paired change             |
| ------- | -------- | -------------------------- | ----------------------------- | ----------------------------- | ------------------------- |
| heavy   | chromium | back_to_today (ms)         | 172.64 [150.09, 351.54]       | 193.55 [129.70, 316.10]       | 4.83 [-62.07, 143.46]     |
| heavy   | chromium | board (ms)                 | 136.14 [126.66, 181.49]       | 137.35 [115.17, 161.56]       | -10.78 [-23.61, 13.63]    |
| heavy   | chromium | board_drag_to_receipt (ms) | 180.53 [169.40, 235.25]       | 184.39 [169.47, 208.60]       | 0.27 [-62.08, 35.70]      |
| heavy   | chromium | capture (ms)               | 428.65 [243.23, 449.92]       | 257.05 [205.94, 326.12]       | -142.84 [-236.02, 71.31]  |
| heavy   | chromium | complete_50 (ms)           | 12962.57 [12412.55, 13581.69] | 12558.36 [11730.59, 13110.77] | -24.15 [-1405.71, 417.16] |
| heavy   | chromium | owner_pss (MiB)            | 33.29 [32.57, 33.79]          | 33.12 [32.85, 34.30]          | 0.32 [-0.84, 1.01]        |
| heavy   | chromium | owner_to_usable (ms)       | 1166.06 [1103.22, 1301.47]    | 1282.15 [1095.17, 1442.56]    | 141.09 [-8.04, 199.72]    |
| heavy   | chromium | project (ms)               | 182.04 [166.53, 298.93]       | 171.36 [144.47, 435.62]       | -10.68 [-154.46, 194.19]  |
| heavy   | chromium | search (ms)                | 434.31 [377.07, 541.40]       | 448.01 [415.52, 573.00]       | 7.53 [-93.38, 167.48]     |
| heavy   | chromium | today (ms)                 | 759.13 [651.46, 834.96]       | 782.70 [644.14, 1033.86]      | 58.28 [-149.44, 198.90]   |
| heavy   | chromium | upcoming (ms)              | 207.12 [161.33, 285.65]       | 190.57 [182.03, 508.51]       | -18.09 [-103.61, 326.14]  |

## Product costs

The unchanged `node scripts/measure-product-costs.mjs "$base" "$candidate" "$scratch/product-costs.json"` ran its standard three alternating observations on fresh profiles. Bundle graph bytes are deterministic. Dynamic rows show medians and ranges with paired changes, taking the within-process median across repeated MCP requests. DOM counts describe the measured project, not a render-time estimate. PID RSS measures only the attached process.

| Surface              | Metric                           | Main                                | Candidate                           | Paired change                    |
| -------------------- | -------------------------------- | ----------------------------------- | ----------------------------------- | -------------------------------- |
| initial              | raw_bytes                        | 1022063                             | 1023473                             | 1410                             |
| initial              | gzip_bytes                       | 291059                              | 291612                              | 553                              |
| optional             | raw_bytes                        | 18089980                            | 18089980                            | 0                                |
| optional             | gzip_bytes                       | 6033565                             | 6033580                             | 15                               |
| voice                | raw_bytes                        | 35388591                            | 35388591                            | 0                                |
| voice                | gzip_bytes                       | 10605829                            | 10605831                            | 2                                |
| connection           | total_completed_encoded_bytes    | 300828 [300828, 300828]             | 301381 [301381, 301381]             | 553 [553, 553]                   |
| connection           | same_origin_static_encoded_bytes | 300828 [300828, 300828]             | 301381 [301381, 301381]             | 553 [553, 553]                   |
| connection           | same_origin_api_encoded_bytes    | 0 [0, 0]                            | 0 [0, 0]                            | 0 [0, 0]                         |
| today                | total_completed_encoded_bytes    | 314214 [314210, 314214]             | 314765 [314761, 314767]             | 551 [547, 557]                   |
| today                | same_origin_static_encoded_bytes | 300810 [300810, 300810]             | 301363 [301363, 301363]             | 553 [553, 553]                   |
| today                | same_origin_api_encoded_bytes    | 13404 [13400, 13404]                | 13402 [13398, 13404]                | -2 [-6, 4]                       |
| quick_add_cumulative | total_completed_encoded_bytes    | 314214 [314210, 314214]             | 314765 [314761, 314767]             | 551 [547, 557]                   |
| quick_add_cumulative | same_origin_static_encoded_bytes | 300810 [300810, 300810]             | 301363 [301363, 301363]             | 553 [553, 553]                   |
| quick_add_cumulative | same_origin_api_encoded_bytes    | 13404 [13400, 13404]                | 13402 [13398, 13404]                | -2 [-6, 4]                       |
| quick_add_increment  | total_completed_encoded_bytes    | 0 [0, 0]                            | 0 [0, 0]                            | 0 [0, 0]                         |
| quick_add_increment  | same_origin_static_encoded_bytes | 0 [0, 0]                            | 0 [0, 0]                            | 0 [0, 0]                         |
| quick_add_increment  | same_origin_api_encoded_bytes    | 0 [0, 0]                            | 0 [0, 0]                            | 0 [0, 0]                         |
| one_page             | rows                             | 100 [100, 100]                      | 100 [100, 100]                      | 0 [0, 0]                         |
| one_page             | row_elements                     | 700 [700, 700]                      | 700 [700, 700]                      | 0 [0, 0]                         |
| one_page             | main_elements                    | 2927 [2927, 2927]                   | 2927 [2927, 2927]                   | 0 [0, 0]                         |
| one_page             | document_elements                | 3173 [3173, 3173]                   | 3173 [3173, 3173]                   | 0 [0, 0]                         |
| two_pages            | rows                             | 200 [200, 200]                      | 200 [200, 200]                      | 0 [0, 0]                         |
| two_pages            | row_elements                     | 1400 [1400, 1400]                   | 1400 [1400, 1400]                   | 0 [0, 0]                         |
| two_pages            | main_elements                    | 5827 [5827, 5827]                   | 5827 [5827, 5827]                   | 0 [0, 0]                         |
| two_pages            | document_elements                | 6073 [6073, 6073]                   | 6073 [6073, 6073]                   | 0 [0, 0]                         |
| initialize           | stdout_bytes                     | 532 [532, 532]                      | 532 [532, 532]                      | 0 [0, 0]                         |
| initialize           | pid_rss_bytes                    | 9338880 [9097216, 10104832]         | 8998912 [8994816, 9195520]          | -339968 [-909312, -102400]       |
| first_list           | stdout_bytes                     | 602820 [602820, 602820]             | 602820 [602820, 602820]             | 0 [0, 0]                         |
| first_list           | pid_rss_bytes                    | 18489344 [18313216, 19259392]       | 18214912 [18210816, 18477056]       | -274432 [-782336, -102400]       |
| repeated_list        | stdout_bytes                     | 602820.0 [602820.0, 602820.0]       | 602820.0 [602820.0, 602820.0]       | 0 [0.0, 0.0]                     |
| repeated_list        | pid_rss_bytes                    | 18563072.0 [18386944.0, 19333120.0] | 18235392.0 [18219008.0, 18485248.0] | -327680.0 [-847872.0, -167936.0] |
| MCP                  | tool_count                       | 75                                  | 75                                  | 0                                |

## Binary identity

| Artifact                            | Main SHA-256                                                       | Candidate SHA-256                                                  |
| ----------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `target/release/junban`             | `997b8cd693658f9bd81e0b6f748c29943ff8dfe9b34c9a9bced54785707d336d` | `b7a6c718feadfe32c346cd0ac21c5eee26ad65b3318326456e7a0751002b4d8e` |
| `target/release/junban-server`      | `464d8ae81865ff935426055a0c1c6dc741c639020f4a2e6e4807b7408c763f60` | `96b3514f349fa19e28e50c6b144821bfbd2d256d71b7e41707e3754e9d889dc8` |
| `target/release/junban-plugin-host` | `6d4f3ef22525ef64daf4d1e1ad9e392a000e9c5e03428550b283a72c66c54ec9` | `20f057e12ec6e3600dc565e3f47780ef170c669550fd423114af1cdb11b6a416` |
| `target/release/junban-mcp`         | `a85b00bfd98a8005e29c900038d4b294f12a002648dc4a9d2b8d4343c8fc72aa` | `66d211477f830d467eacdbdb7db745a94c27a0cc8c47a5c9173be103e29b2e48` |
| `dist/.vite/manifest.json`          | `38deb718ca071cead9ddabe3badedf0d1ff55218e5503eb8a94364003f81268a` | `b95cd3add84927cafc7a24025c0f45a78dc9b17ee17fb6a4797b1b1c2ad0d653` |
