# Matched release measurements

Compare [864593b](https://github.com/Artificial-Source/Junban/commit/864593b9cb5b6b01b3e611a6b0686f5ecd4dc583) and [95ac2ce](https://github.com/Artificial-Source/Junban/commit/95ac2cee8c89f3d9b2e0c4bf4c4cdf454eeb95eb) using the original locked optimized releases. This comparison precedes the new fixes. It excludes the dependency refreshes. See the [host and release configuration](README.md#reproduction-boundaries) and [investigation log](resume.md).

## Protocol

Run the [documented protocol](../../../../performance.md#comparing-everyday-workflows) with an empty output directory per persona and surface. Launch each pair in alternating order with no concurrent builds. Every table shows the median and the full range. Compute differences within pairs as candidate minus baseline, then take their median. There are five pairs per table except where stated. Lower elapsed times, bytes and CPU time generally help. Process CPU percentage alone depends on elapsed time. The Xvfb browser timings include Playwright waits.

The same baseline-generated, stopped synthetic profiles were copied per launch. IDs, exports, raw samples, credentials and profile paths stay private.

| Profile | Tasks  | Anchor date | Database SHA-256                                                   |
| ------- | ------ | ----------- | ------------------------------------------------------------------ |
| light   | 240    | 2026-12-29  | `29fcc53eb48833523e10fdad44dbe4fa1c64cc7429149551040c49e7ea20b273` |
| heavy   | 25000  | 2026-12-29  | `bfaa2dc8a4fa7fa113cd2481f9d73da2eab2dfe331c01e4df1373944fa7f8736` |
| extreme | 100000 | 2026-12-29  | `a6a395dc018a20ce9f824a55620e7b0862f8300b4f710db67f4770ea84c69d36` |

Run from the clean candidate with the two absolute checkout paths in `base` and `candidate`. Set `scratch` to a private directory outside the checkouts. Use the pinned browser binaries, WebKitGTK libraries and private Xvfb.

```bash
for surface in automation data chromium webkit; do
  for persona in light heavy extreme; do
    out="$scratch/paired-$surface-$persona"
    python3 -B scripts/optimization/journeys.py \
      --build "$(git -C "$base" rev-parse HEAD)" "$base/target/release" "$base/dist" \
      --build "$(git -C "$candidate" rev-parse HEAD)" "$candidate/target/release" "$candidate/dist" \
      --personas "$scratch/personas" --package-root "$candidate" --output "$out" \
      --persona "$persona" --surface "$surface"
    python3 -B scripts/optimization/summarize.py "$out"
  done
done
```

## Fresh profile diagnostics

The original hosted command failed to start the first systemd user service on both builds. There is no cgroup result. These supplemental PID measurements run the same workload directly with five alternating fresh process pairs. Health measures spawn to the ready response. PSS is proportional set size. Peak RSS is the process high-water mark. CPU uses Linux process ticks and one logical core as 100%. Zero idle ticks means no CPU time reached the sampling resolution in the settling interval.

| Metric         | Baseline                   | Candidate                  | Paired change            |
| -------------- | -------------------------- | -------------------------- | ------------------------ |
| health_ms      | 103.990 [77.176, 184.310]  | 104.284 [77.365, 177.209]  | -2.635 [-51.585, 99.176] |
| idle_cpu_pct   | 0.000 [0.000, 0.000]       | 0.000 [0.000, 0.000]       | 0.000 [0.000, 0.000]     |
| idle_pss_MiB   | 16.370 [16.300, 16.745]    | 16.644 [16.573, 16.979]    | 0.219 [-0.141, 0.680]    |
| warm_pss_MiB   | 20.624 [20.468, 20.687]    | 20.683 [20.663, 20.987]    | 0.215 [-0.023, 0.383]    |
| peak_rss_MiB   | 21.426 [21.270, 21.488]    | 21.484 [21.465, 21.789]    | 0.215 [-0.023, 0.383]    |
| active_cpu_ms  | 280.000 [240.000, 310.000] | 260.000 [240.000, 290.000] | 0.000 [-70.000, 50.000]  |
| active_cpu_pct | 66.830 [58.927, 70.259]    | 64.147 [62.590, 71.166]    | 1.856 [-6.112, 4.018]    |
| static_read_ms | 0.490 [0.424, 0.597]       | 0.541 [0.463, 0.577]       | 0.039 [-0.023, 0.101]    |
| create_ms      | 1.367 [1.247, 1.483]       | 1.351 [1.179, 1.470]       | 0.028 [-0.157, 0.045]    |
| list_ms        | 0.956 [0.827, 1.072]       | 1.137 [0.830, 1.225]       | 0.153 [-0.233, 0.310]    |
| replace_ms     | 1.470 [1.331, 1.559]       | 1.355 [1.210, 1.468]       | -0.091 [-0.215, 0.024]   |
| complete_ms    | 1.395 [1.306, 1.540]       | 1.495 [1.370, 1.569]       | 0.016 [-0.025, 0.263]    |
| uncomplete_ms  | 1.475 [1.402, 1.567]       | 1.544 [1.475, 1.689]       | 0.065 [-0.091, 0.217]    |
| delete_ms      | 1.525 [1.381, 1.664]       | 1.493 [1.374, 1.666]       | -0.042 [-0.290, 0.284]   |

## HTTP diagnostics

For each independent launch, verify 15 first pages, 15 pages starting 90% into the same creation ordering and 15 conditional title edits with receipt and saved state readback. Pages contain 20 rows. Compare the medians per launch. The loop includes readback and client time. Ready CPU includes startup. The second complete cohort checks the higher startup readings on heavy.

### Initial cohort

| Persona | Metric            | Base                          | Candidate                     | Paired difference             |
| ------- | ----------------- | ----------------------------- | ----------------------------- | ----------------------------- |
| light   | after_pss_MiB     | 19.933 [19.901, 19.948]       | 19.796 [19.647, 20.042]       | -0.145 [-0.285, 0.098]        |
| light   | first_ms          | 0.867 [0.781, 0.900]          | 0.852 [0.786, 1.028]          | 0.072 [-0.113, 0.229]         |
| light   | health_ms         | 77.371 [77.191, 116.462]      | 77.714 [77.200, 80.207]       | 0.372 [-39.262, 2.836]        |
| light   | late_ms           | 0.992 [0.946, 1.230]          | 0.970 [0.848, 1.098]          | 0.024 [-0.327, 0.081]         |
| light   | loop_cpu_ms       | 40.000 [30.000, 50.000]       | 50.000 [40.000, 80.000]       | 10.000 [-10.000, 40.000]      |
| light   | loop_pct_one_core | 55.773 [45.125, 68.736]       | 57.949 [50.817, 67.749]       | 11.852 [-10.787, 19.294]      |
| light   | loop_wall_ms      | 71.720 [66.481, 85.913]       | 78.714 [69.026, 118.083]      | 6.995 [-9.986, 46.522]        |
| light   | patch_ms          | 1.568 [1.417, 1.848]          | 1.692 [1.505, 1.800]          | 0.189 [-0.343, 0.375]         |
| light   | peak_RSS_MiB      | 20.734 [20.703, 20.750]       | 20.598 [20.449, 20.844]       | -0.145 [-0.285, 0.098]        |
| light   | ready_cpu_ms      | 50.000 [50.000, 80.000]       | 50.000 [50.000, 60.000]       | 0.000 [-30.000, 0.000]        |
| light   | ready_pss_MiB     | 17.428 [17.287, 17.518]       | 17.631 [17.580, 17.721]       | 0.203 [0.133, 0.426]          |
| heavy   | after_pss_MiB     | 25.642 [25.403, 25.880]       | 25.392 [25.220, 25.903]       | -0.348 [-0.488, 0.500]        |
| heavy   | first_ms          | 1.062 [0.942, 1.322]          | 1.123 [0.898, 1.209]          | 0.064 [-0.276, 0.197]         |
| heavy   | health_ms         | 380.586 [355.587, 381.324]    | 431.625 [381.526, 465.656]    | 52.780 [0.202, 85.070]        |
| heavy   | late_ms           | 3.276 [3.106, 3.960]          | 1.088 [0.939, 1.419]          | -2.252 [-2.810, -1.687]       |
| heavy   | loop_cpu_ms       | 130.000 [110.000, 150.000]    | 80.000 [70.000, 100.000]      | -50.000 [-60.000, -10.000]    |
| heavy   | loop_pct_one_core | 80.888 [74.532, 85.804]       | 72.286 [70.471, 75.351]       | -9.227 [-13.675, 0.818]       |
| heavy   | loop_wall_ms      | 154.493 [139.854, 191.137]    | 111.636 [96.837, 133.559]     | -49.079 [-57.578, -14.874]    |
| heavy   | patch_ms          | 2.619 [2.574, 3.175]          | 1.708 [1.547, 2.406]          | -0.958 [-1.177, -0.213]       |
| heavy   | peak_RSS_MiB      | 26.465 [26.227, 26.703]       | 26.215 [26.043, 26.727]       | -0.348 [-0.488, 0.500]        |
| heavy   | ready_cpu_ms      | 390.000 [390.000, 400.000]    | 440.000 [390.000, 480.000]    | 50.000 [-10.000, 80.000]      |
| heavy   | ready_pss_MiB     | 23.899 [23.759, 23.919]       | 23.720 [23.560, 24.083]       | -0.043 [-0.359, 0.176]        |
| extreme | after_pss_MiB     | 25.653 [25.462, 25.712]       | 25.454 [25.091, 25.595]       | -0.215 [-0.562, 0.066]        |
| extreme | first_ms          | 1.091 [1.069, 1.153]          | 1.153 [1.042, 1.385]          | 0.072 [-0.079, 0.264]         |
| extreme | health_ms         | 1116.869 [1011.673, 1508.926] | 1141.544 [1064.947, 1233.675] | -25.552 [-275.251, 129.871]   |
| extreme | late_ms           | 9.272 [8.977, 9.704]          | 1.243 [1.116, 1.336]          | -8.007 [-8.460, -7.766]       |
| extreme | loop_cpu_ms       | 260.000 [250.000, 280.000]    | 130.000 [110.000, 140.000]    | -140.000 [-170.000, -120.000] |
| extreme | loop_pct_one_core | 82.970 [79.868, 84.821]       | 62.312 [60.740, 73.963]       | -20.442 [-22.230, -5.905]     |
| extreme | loop_wall_ms      | 317.366 [311.982, 337.471]    | 183.890 [175.763, 224.677]    | -134.428 [-156.372, -87.305]  |
| extreme | patch_ms          | 4.926 [4.720, 5.119]          | 3.874 [3.796, 4.923]          | -0.923 [-1.245, -0.003]       |
| extreme | peak_RSS_MiB      | 26.477 [26.285, 26.535]       | 26.277 [25.914, 26.418]       | -0.215 [-0.562, 0.066]        |
| extreme | ready_cpu_ms      | 1150.000 [1050.000, 1520.000] | 1170.000 [1100.000, 1250.000] | -10.000 [-270.000, 120.000]   |
| extreme | ready_pss_MiB     | 23.860 [23.735, 23.981]       | 23.790 [23.509, 23.849]       | -0.051 [-0.426, 0.066]        |

### Replication

| Persona | Metric            | Base                          | Candidate                     | Paired difference             |
| ------- | ----------------- | ----------------------------- | ----------------------------- | ----------------------------- |
| light   | after_pss_MiB     | 19.722 [19.655, 19.901]       | 19.783 [19.741, 19.812]       | 0.074 [-0.090, 0.109]         |
| light   | first_ms          | 0.865 [0.810, 1.199]          | 0.962 [0.808, 1.182]          | 0.130 [-0.391, 0.372]         |
| light   | health_ms         | 78.038 [77.316, 147.824]      | 77.447 [77.102, 77.803]       | -0.706 [-70.377, 0.487]       |
| light   | late_ms           | 0.998 [0.908, 1.137]          | 1.001 [0.874, 1.203]          | 0.093 [-0.260, 0.104]         |
| light   | loop_cpu_ms       | 40.000 [40.000, 50.000]       | 50.000 [30.000, 70.000]       | 10.000 [-20.000, 30.000]      |
| light   | loop_pct_one_core | 58.320 [52.794, 66.545]       | 56.885 [41.116, 59.422]       | -2.140 [-15.637, -0.077]      |
| light   | loop_wall_ms      | 75.137 [64.975, 88.100]       | 85.847 [72.964, 133.374]      | 17.259 [-15.137, 57.608]      |
| light   | patch_ms          | 1.715 [1.363, 2.072]          | 1.706 [1.503, 2.059]          | 0.204 [-0.445, 0.360]         |
| light   | peak_RSS_MiB      | 20.535 [20.469, 20.715]       | 20.602 [20.555, 20.625]       | 0.074 [-0.090, 0.109]         |
| light   | ready_cpu_ms      | 50.000 [50.000, 60.000]       | 50.000 [50.000, 60.000]       | 0.000 [0.000, 10.000]         |
| light   | ready_pss_MiB     | 17.351 [17.276, 17.589]       | 17.440 [17.276, 17.577]       | 0.000 [-0.148, 0.117]         |
| heavy   | after_pss_MiB     | 25.757 [25.562, 25.925]       | 25.569 [25.390, 25.769]       | -0.191 [-0.242, 0.184]        |
| heavy   | first_ms          | 1.051 [1.003, 1.082]          | 1.048 [0.919, 1.157]          | -0.011 [-0.083, 0.150]        |
| heavy   | health_ms         | 380.916 [361.090, 382.061]    | 409.630 [354.870, 417.048]    | 27.569 [-25.394, 36.133]      |
| heavy   | late_ms           | 3.095 [3.030, 3.566]          | 1.157 [1.076, 1.300]          | -1.962 [-2.266, -1.938]       |
| heavy   | loop_cpu_ms       | 130.000 [110.000, 140.000]    | 90.000 [80.000, 90.000]       | -40.000 [-50.000, -20.000]    |
| heavy   | loop_pct_one_core | 80.601 [69.256, 87.235]       | 74.710 [70.792, 80.232]       | -6.905 [-13.063, 10.976]      |
| heavy   | loop_wall_ms      | 149.023 [139.229, 187.710]    | 113.007 [112.175, 121.339]    | -35.874 [-75.536, -26.347]    |
| heavy   | patch_ms          | 2.546 [2.310, 3.095]          | 1.868 [1.757, 2.028]          | -0.667 [-1.067, -0.504]       |
| heavy   | peak_RSS_MiB      | 26.590 [26.395, 26.758]       | 26.402 [26.223, 26.602]       | -0.191 [-0.242, 0.184]        |
| heavy   | ready_cpu_ms      | 390.000 [380.000, 410.000]    | 430.000 [370.000, 460.000]    | 20.000 [-10.000, 70.000]      |
| heavy   | ready_pss_MiB     | 23.944 [23.890, 24.347]       | 23.968 [23.788, 24.112]       | 0.035 [-0.273, 0.168]         |
| extreme | after_pss_MiB     | 25.081 [24.991, 25.847]       | 25.073 [24.937, 25.612]       | 0.059 [-0.910, 0.230]         |
| extreme | first_ms          | 1.077 [0.923, 1.137]          | 1.051 [1.033, 1.428]          | 0.029 [-0.042, 0.291]         |
| extreme | health_ms         | 1117.651 [1086.160, 1204.972] | 1161.069 [1040.756, 1239.086] | -5.600 [-57.282, 152.926]     |
| extreme | late_ms           | 9.094 [8.836, 9.903]          | 1.214 [1.144, 1.345]          | -7.814 [-8.748, -7.491]       |
| extreme | loop_cpu_ms       | 270.000 [250.000, 280.000]    | 140.000 [100.000, 150.000]    | -120.000 [-170.000, -120.000] |
| extreme | loop_pct_one_core | 81.209 [78.642, 85.755]       | 71.261 [56.978, 72.951]       | -9.948 [-27.585, -5.866]      |
| extreme | loop_wall_ms      | 319.288 [314.851, 346.357]    | 191.911 [175.505, 214.596]    | -139.266 [-154.446, -100.255] |
| extreme | patch_ms          | 4.733 [4.583, 5.382]          | 3.713 [3.554, 4.030]          | -1.029 [-1.353, -0.870]       |
| extreme | peak_RSS_MiB      | 25.914 [25.824, 26.680]       | 25.906 [25.770, 26.445]       | 0.059 [-0.910, 0.230]         |
| extreme | ready_cpu_ms      | 1130.000 [1120.000, 1230.000] | 1190.000 [1080.000, 1320.000] | 0.000 [-50.000, 200.000]      |
| extreme | ready_pss_MiB     | 23.542 [23.448, 23.897]       | 23.710 [23.581, 23.890]       | 0.055 [-0.270, 0.277]         |

## Prepared statement diagnostics

Use the SQLite 3.54.1 archive from the actual optimized owner build on each stopped database. Compare returned rows before measuring. Each pair reverses the preceding order and each observation averages 20 executions of a prepared statement on a single read-only connection. The cursor selects up to 51 keys at 90% by creation time and ID. The byte total sums retained event sizes. This isolates interpreter work from HTTP and serialization.

| Profile | Query       | Main VM steps | Candidate VM steps | Main ms                 | Candidate ms            | Paired change ms           |
| ------- | ----------- | ------------- | ------------------ | ----------------------- | ----------------------- | -------------------------- |
| light   | cursor      | 1411          | 335                | 0.0167 [0.0166, 0.0175] | 0.0034 [0.0033, 0.0035] | -0.0133 [-0.0141, -0.0131] |
| light   | event_bytes | 166           | 135                | 0.0035 [0.0034, 0.0091] | 0.0023 [0.0023, 0.0024] | -0.0012 [-0.0066, -0.0011] |
| heavy   | cursor      | 113322        | 685                | 1.5499 [1.4422, 1.9018] | 0.0067 [0.0067, 0.0078] | -1.5431 [-1.8950, -1.4354] |
| heavy   | event_bytes | 2446          | 1959               | 0.3150 [0.2697, 0.6214] | 0.0379 [0.0337, 0.0520] | -0.2630 [-0.5877, -0.2343] |
| extreme | cursor      | 450818        | 532                | 6.9978 [6.8518, 7.9534] | 0.0052 [0.0051, 0.0057] | -6.9927 [-7.9483, -6.8468] |
| extreme | event_bytes | 7056          | 5647               | 1.3874 [1.3506, 1.7512] | 0.8567 [0.7926, 1.1377] | -0.5467 [-0.6345, -0.4471] |

## HTTP, CLI and MCP

| Persona | Surface    | Metric              | 864593b9cb           | 95ac2cee8c           | Paired change       |
| ------- | ---------- | ------------------- | -------------------- | -------------------- | ------------------- |
| light   | automation | api_miss (ms)       | 0.82 [0.78, 1.06]    | 0.74 [0.70, 1.00]    | -0.10 [-0.27, 0.22] |
| light   | automation | api_project (ms)    | 1.13 [1.01, 1.37]    | 1.05 [0.94, 1.26]    | -0.06 [-0.32, 0.13] |
| light   | automation | api_search (ms)     | 0.96 [0.87, 1.06]    | 0.84 [0.76, 0.90]    | -0.17 [-0.25, 0.02] |
| light   | automation | api_today (ms)      | 1.64 [1.46, 2.00]    | 1.71 [1.49, 1.92]    | -0.08 [-0.19, 0.33] |
| light   | automation | cli_today (ms)      | 44.00 [42.79, 47.31] | 43.83 [43.61, 45.74] | -0.17 [-3.09, 2.31] |
| light   | automation | mcp_bulk_25 (ms)    | 8.73 [6.81, 9.99]    | 9.37 [7.98, 11.35]   | 0.30 [-1.00, 4.54]  |
| light   | automation | mcp_initialize (ms) | 9.26 [8.39, 10.00]   | 9.07 [8.56, 10.24]   | 0.19 [-0.73, 1.45]  |
| light   | automation | mcp_list (ms)       | 2.89 [2.70, 3.01]    | 2.47 [2.45, 3.05]    | -0.37 [-0.55, 0.35] |
| light   | automation | mcp_pss (MiB)       | 16.99 [16.76, 17.01] | 16.95 [16.88, 17.07] | -0.04 [-0.13, 0.31] |
| light   | automation | mcp_search (ms)     | 1.35 [1.13, 1.60]    | 1.26 [1.15, 1.40]    | -0.14 [-0.31, 0.13] |
| light   | automation | owner_pss (MiB)     | 20.93 [20.72, 21.16] | 21.07 [20.98, 21.24] | 0.28 [-0.18, 0.34]  |

| Persona | Surface    | Metric              | 864593b9cb           | 95ac2cee8c           | Paired change        |
| ------- | ---------- | ------------------- | -------------------- | -------------------- | -------------------- |
| heavy   | automation | api_miss (ms)       | 8.14 [7.72, 8.45]    | 7.71 [7.45, 8.03]    | -0.12 [-0.97, -0.02] |
| heavy   | automation | api_project (ms)    | 1.43 [1.24, 1.53]    | 1.43 [1.37, 1.46]    | 0.03 [-0.15, 0.18]   |
| heavy   | automation | api_search (ms)     | 7.32 [6.74, 8.57]    | 6.88 [6.51, 8.12]    | -0.44 [-2.06, 0.88]  |
| heavy   | automation | api_today (ms)      | 8.49 [8.12, 9.18]    | 8.14 [7.70, 8.99]    | -0.03 [-1.47, 0.41]  |
| heavy   | automation | cli_today (ms)      | 53.04 [51.89, 57.19] | 54.82 [51.71, 57.32] | -0.18 [-0.74, 3.39]  |
| heavy   | automation | mcp_bulk_25 (ms)    | 10.20 [8.59, 12.80]  | 10.22 [7.63, 13.11]  | -0.95 [-2.23, 3.69]  |
| heavy   | automation | mcp_initialize (ms) | 8.80 [7.99, 10.25]   | 8.23 [7.83, 10.04]   | -0.17 [-2.37, 0.97]  |
| heavy   | automation | mcp_list (ms)       | 9.55 [9.29, 10.69]   | 9.54 [9.08, 10.71]   | -0.47 [-1.15, 1.22]  |
| heavy   | automation | mcp_pss (MiB)       | 17.00 [16.88, 17.01] | 16.95 [16.67, 17.07] | 0.07 [-0.33, 0.07]   |
| heavy   | automation | mcp_search (ms)     | 8.10 [7.54, 8.78]    | 7.60 [7.29, 8.14]    | -0.27 [-1.48, 0.40]  |
| heavy   | automation | owner_pss (MiB)     | 26.51 [26.27, 26.60] | 26.32 [26.08, 26.52] | -0.07 [-0.43, 0.10]  |

| Persona | Surface    | Metric              | 864593b9cb           | 95ac2cee8c           | Paired change       |
| ------- | ---------- | ------------------- | -------------------- | -------------------- | ------------------- |
| extreme | automation | api_miss (ms)       | 26.89 [26.67, 31.72] | 28.69 [26.23, 29.19] | -0.45 [-2.52, 2.15] |
| extreme | automation | api_project (ms)    | 1.70 [1.57, 1.81]    | 1.81 [1.41, 1.97]    | 0.02 [-0.16, 0.28]  |
| extreme | automation | api_search (ms)     | 23.93 [23.32, 28.23] | 24.48 [23.76, 25.22] | -0.07 [-3.01, 0.67] |
| extreme | automation | api_today (ms)      | 23.67 [23.38, 28.38] | 24.21 [23.43, 24.88] | -0.07 [-3.50, 0.79] |
| extreme | automation | cli_today (ms)      | 69.43 [65.64, 71.39] | 68.51 [67.27, 74.10] | 0.96 [-4.12, 3.88]  |
| extreme | automation | mcp_bulk_25 (ms)    | 12.27 [9.55, 14.95]  | 11.76 [10.00, 14.04] | -0.91 [-2.28, 2.19] |
| extreme | automation | mcp_initialize (ms) | 9.25 [8.63, 14.38]   | 9.72 [7.63, 10.83]   | 0.52 [-6.75, 2.04]  |
| extreme | automation | mcp_list (ms)       | 26.12 [24.24, 27.69] | 25.46 [24.70, 29.83] | 0.24 [-1.52, 2.14]  |
| extreme | automation | mcp_pss (MiB)       | 16.96 [16.80, 17.14] | 17.02 [16.81, 17.08] | -0.05 [-0.15, 0.27] |
| extreme | automation | mcp_search (ms)     | 25.06 [23.81, 27.49] | 24.73 [24.32, 25.53] | -0.12 [-2.77, 1.72] |
| extreme | automation | owner_pss (MiB)     | 26.44 [26.25, 26.51] | 26.52 [25.96, 26.68] | 0.07 [-0.42, 0.21]  |

## Export, backup and restore

| Persona | Surface | Metric          | 864593b9cb              | 95ac2cee8c              | Paired change         |
| ------- | ------- | --------------- | ----------------------- | ----------------------- | --------------------- |
| light   | data    | backup (ms)     | 89.91 [88.16, 103.23]   | 109.74 [91.25, 144.86]  | 19.82 [-11.98, 56.71] |
| light   | data    | export (ms)     | 5.71 [5.05, 7.48]       | 5.26 [4.52, 6.10]       | -0.53 [-1.73, 0.94]   |
| light   | data    | owner_pss (MiB) | 19.27 [19.21, 19.49]    | 19.32 [19.21, 19.64]    | 0.09 [-0.28, 0.19]    |
| light   | data    | restore (ms)    | 135.51 [114.87, 157.28] | 127.51 [120.50, 145.38] | -0.16 [-11.89, 5.63]  |

| Persona | Surface | Metric          | 864593b9cb                 | 95ac2cee8c                 | Paired change             |
| ------- | ------- | --------------- | -------------------------- | -------------------------- | ------------------------- |
| heavy   | data    | backup (ms)     | 2749.69 [2435.76, 3012.18] | 2640.03 [2271.83, 2755.87] | -163.93 [-291.48, 165.59] |
| heavy   | data    | export (ms)     | 247.90 [229.52, 287.98]    | 239.08 [237.19, 243.89]    | -10.71 [-49.82, 10.39]    |
| heavy   | data    | owner_pss (MiB) | 23.41 [23.16, 23.82]       | 23.36 [23.24, 23.83]       | 0.04 [-0.58, 0.42]        |
| heavy   | data    | restore (ms)    | 3346.15 [3069.97, 3704.58] | 3212.71 [3053.28, 3609.14] | -292.88 [-440.11, 280.75] |

| Persona | Surface | Metric          | 864593b9cb                  | 95ac2cee8c                 | Paired change             |
| ------- | ------- | --------------- | --------------------------- | -------------------------- | ------------------------- |
| extreme | data    | backup (ms)     | 7146.03 [6876.64, 7844.27]  | 7550.62 [7121.40, 8795.97] | 244.76 [13.73, 951.69]    |
| extreme | data    | export (ms)     | 981.36 [946.78, 1355.92]    | 1014.04 [898.69, 1078.96]  | -65.31 [-313.57, 67.26]   |
| extreme | data    | owner_pss (MiB) | 23.39 [23.29, 23.67]        | 23.42 [23.07, 23.92]       | 0.12 [-0.61, 0.55]        |
| extreme | data    | restore (ms)    | 9426.57 [9024.24, 12305.84] | 9675.38 [9160.90, 9784.92] | 358.34 [-2630.45, 626.86] |

### Extreme replication

Repeat the full ten launches after all five initial paired backup differences were positive. Keep the two cohorts separate.

| Persona | Surface | Metric          | 864593b9cb                 | 95ac2cee8c                  | Paired change            |
| ------- | ------- | --------------- | -------------------------- | --------------------------- | ------------------------ |
| extreme | data    | backup (ms)     | 7481.23 [7315.13, 7716.16] | 7426.90 [6912.06, 8262.08]  | 4.60 [-403.07, 780.85]   |
| extreme | data    | export (ms)     | 1048.16 [934.14, 1226.77]  | 1003.58 [983.41, 1179.23]   | -64.75 [-223.19, 203.10] |
| extreme | data    | owner_pss (MiB) | 23.42 [23.32, 23.83]       | 23.60 [23.36, 23.89]        | 0.16 [-0.18, 0.28]       |
| extreme | data    | restore (ms)    | 8939.67 [8569.62, 9208.01] | 9154.61 [8518.60, 10161.29] | 264.47 [-421.07, 953.28] |

## Chromium

| Persona | Surface  | Metric                     | 864593b9cb                 | 95ac2cee8c                  | Paired change             |
| ------- | -------- | -------------------------- | -------------------------- | --------------------------- | ------------------------- |
| light   | chromium | back_to_today (ms)         | 144.67 [123.98, 223.11]    | 140.30 [129.46, 232.62]     | -11.66 [-77.35, 98.59]    |
| light   | chromium | board (ms)                 | 109.10 [92.29, 182.55]     | 105.88 [86.68, 108.89]      | -1.41 [-95.87, 16.60]     |
| light   | chromium | board_drag_to_receipt (ms) | 159.65 [133.52, 182.35]    | 153.20 [135.18, 177.13]     | -7.30 [-14.08, 27.75]     |
| light   | chromium | capture (ms)               | 224.45 [196.38, 303.65]    | 243.34 [233.68, 294.86]     | 30.10 [-67.53, 76.79]     |
| light   | chromium | complete_50 (ms)           | 8755.91 [8262.28, 9134.75] | 8980.74 [8508.78, 10768.53] | 224.83 [-616.19, 1955.88] |
| light   | chromium | owner_pss (MiB)            | 21.92 [21.73, 22.22]       | 22.00 [21.68, 22.38]        | 0.16 [-0.31, 0.55]        |
| light   | chromium | owner_to_usable (ms)       | 636.01 [579.71, 655.94]    | 621.17 [469.05, 721.15]     | 8.42 [-176.00, 141.44]    |
| light   | chromium | project (ms)               | 112.79 [103.82, 161.15]    | 121.81 [93.07, 133.87]      | -11.38 [-27.28, 28.28]    |
| light   | chromium | search (ms)                | 398.00 [381.93, 471.41]    | 479.07 [389.08, 547.70]     | 76.30 [-8.92, 93.10]      |
| light   | chromium | today (ms)                 | 482.30 [445.68, 548.21]    | 520.76 [389.27, 595.98]     | 56.54 [-147.82, 150.29]   |
| light   | chromium | upcoming (ms)              | 186.19 [168.56, 297.06]    | 176.29 [165.06, 181.06]     | -9.89 [-132.00, 11.01]    |

| Persona | Surface  | Metric                     | 864593b9cb                    | 95ac2cee8c                    | Paired change              |
| ------- | -------- | -------------------------- | ----------------------------- | ----------------------------- | -------------------------- |
| heavy   | chromium | back_to_today (ms)         | 161.55 [156.89, 207.84]       | 162.55 [125.21, 208.22]       | -20.64 [-82.62, 51.19]     |
| heavy   | chromium | board (ms)                 | 143.88 [129.24, 156.69]       | 141.60 [116.21, 157.74]       | 0.25 [-40.48, 12.36]       |
| heavy   | chromium | board_drag_to_receipt (ms) | 185.80 [173.83, 200.05]       | 187.30 [163.49, 203.56]       | 4.84 [-27.45, 27.97]       |
| heavy   | chromium | capture (ms)               | 284.82 [192.48, 382.03]       | 237.68 [192.23, 415.33]       | -0.25 [-61.83, 130.51]     |
| heavy   | chromium | complete_50 (ms)           | 12097.27 [11975.05, 13353.37] | 12086.40 [11511.11, 12285.62] | -463.93 [-1408.41, 205.26] |
| heavy   | chromium | owner_pss (MiB)            | 33.72 [33.13, 34.27]          | 33.15 [33.08, 34.13]          | -0.53 [-0.94, -0.00]       |
| heavy   | chromium | owner_to_usable (ms)       | 1082.66 [1030.63, 1262.55]    | 1077.50 [1065.44, 1130.51]    | 34.81 [-132.04, 45.31]     |
| heavy   | chromium | project (ms)               | 177.06 [141.85, 190.33]       | 199.18 [159.11, 243.49]       | 22.12 [-2.13, 74.59]       |
| heavy   | chromium | search (ms)                | 440.65 [404.72, 555.59]       | 467.38 [418.94, 519.60]       | 16.38 [-35.99, 42.96]      |
| heavy   | chromium | today (ms)                 | 663.94 [635.00, 758.31]       | 642.06 [619.17, 670.00]       | -36.58 [-104.30, 24.19]    |
| heavy   | chromium | upcoming (ms)              | 190.94 [167.10, 264.51]       | 197.60 [174.73, 217.90]       | 15.28 [-89.78, 35.33]      |

| Persona | Surface  | Metric                     | 864593b9cb                    | 95ac2cee8c                    | Paired change               |
| ------- | -------- | -------------------------- | ----------------------------- | ----------------------------- | --------------------------- |
| extreme | chromium | back_to_today (ms)         | 89.50 [67.12, 136.84]         | 103.10 [93.01, 186.31]        | 13.49 [-26.63, 119.19]      |
| extreme | chromium | board (ms)                 | 175.71 [150.07, 180.60]       | 177.25 [132.63, 189.71]       | 3.46 [-47.96, 15.49]        |
| extreme | chromium | board_drag_to_receipt (ms) | 199.29 [171.57, 216.14]       | 196.47 [188.33, 363.17]       | -2.82 [-23.49, 178.51]      |
| extreme | chromium | capture (ms)               | 342.84 [275.99, 1085.59]      | 255.89 [203.31, 470.11]       | -139.53 [-615.48, -20.10]   |
| extreme | chromium | complete_50 (ms)           | 19067.59 [18528.26, 22665.65] | 19336.28 [18107.13, 21085.04] | -960.45 [-3201.87, 2483.42] |
| extreme | chromium | owner_pss (MiB)            | 39.24 [38.97, 46.36]          | 39.04 [38.93, 39.31]          | -0.04 [-7.32, 0.07]         |
| extreme | chromium | owner_to_usable (ms)       | 2412.17 [2239.48, 2615.61]    | 2578.04 [2357.93, 2698.45]    | 30.91 [-54.24, 458.96]      |
| extreme | chromium | project (ms)               | 246.48 [231.95, 276.62]       | 318.28 [264.01, 330.92]       | 54.29 [-1.00, 86.33]        |
| extreme | chromium | search (ms)                | 587.41 [421.20, 800.84]       | 514.03 [478.27, 560.45]       | -73.38 [-241.84, 78.09]     |
| extreme | chromium | today (ms)                 | 1334.67 [1065.12, 1439.12]    | 1330.28 [1107.38, 1378.43]    | 43.75 [-288.97, 265.16]     |
| extreme | chromium | upcoming (ms)              | 302.34 [239.58, 717.85]       | 259.40 [209.21, 344.59]       | -31.27 [-373.27, 28.10]     |

## WebKitGTK

| Persona | Surface | Metric                     | 864593b9cb                    | 95ac2cee8c                    | Paired change              |
| ------- | ------- | -------------------------- | ----------------------------- | ----------------------------- | -------------------------- |
| light   | webkit  | back_to_today (ms)         | 535.69 [502.24, 663.55]       | 550.05 [532.09, 596.12]       | 10.05 [-131.47, 93.88]     |
| light   | webkit  | board (ms)                 | 293.18 [200.82, 341.92]       | 285.05 [274.18, 330.09]       | -8.13 [-67.74, 117.41]     |
| light   | webkit  | board_drag_to_receipt (ms) | 742.97 [656.16, 878.28]       | 740.07 [661.42, 1254.14]      | 5.26 [-213.35, 511.16]     |
| light   | webkit  | capture (ms)               | 229.95 [189.22, 1117.27]      | 268.16 [208.86, 307.22]       | 7.80 [-868.18, 118.00]     |
| light   | webkit  | complete_50 (ms)           | 19168.47 [18383.09, 20429.21] | 19421.74 [17319.26, 20807.70] | 253.27 [-1101.35, 1017.55] |
| light   | webkit  | owner_pss (MiB)            | 22.17 [21.86, 22.31]          | 22.19 [22.07, 22.45]          | 0.23 [-0.17, 0.30]         |
| light   | webkit  | owner_to_usable (ms)       | 798.19 [752.70, 967.29]       | 772.06 [676.35, 1494.84]      | -6.64 [-290.94, 696.66]    |
| light   | webkit  | project (ms)               | 196.42 [163.09, 212.62]       | 185.40 [173.13, 236.57]       | -11.53 [-17.10, 73.48]     |
| light   | webkit  | search (ms)                | 662.78 [632.78, 1116.79]      | 676.36 [643.93, 938.14]       | -8.22 [-178.65, 128.84]    |
| light   | webkit  | today (ms)                 | 712.58 [646.82, 843.77]       | 689.36 [589.07, 1359.51]      | -68.63 [-254.71, 646.93]   |
| light   | webkit  | upcoming (ms)              | 267.92 [266.46, 876.80]       | 259.28 [245.58, 474.79]       | -12.76 [-536.57, 161.67]   |

| Persona | Surface | Metric                     | 864593b9cb                    | 95ac2cee8c                    | Paired change              |
| ------- | ------- | -------------------------- | ----------------------------- | ----------------------------- | -------------------------- |
| heavy   | webkit  | back_to_today (ms)         | 715.51 [627.56, 920.62]       | 694.75 [662.34, 718.82]       | 3.31 [-258.28, 67.19]      |
| heavy   | webkit  | board (ms)                 | 406.21 [314.85, 489.99]       | 354.02 [306.71, 498.52]       | -39.09 [-145.88, 124.50]   |
| heavy   | webkit  | board_drag_to_receipt (ms) | 725.04 [658.74, 860.13]       | 775.51 [619.41, 859.60]       | -0.53 [-105.09, 161.94]    |
| heavy   | webkit  | capture (ms)               | 196.20 [190.10, 268.14]       | 234.45 [187.10, 287.78]       | 6.98 [-33.69, 74.51]       |
| heavy   | webkit  | complete_50 (ms)           | 19692.51 [18529.29, 23788.61] | 21350.92 [20201.75, 23925.17] | 544.58 [-2679.74, 4739.44] |
| heavy   | webkit  | owner_pss (MiB)            | 33.28 [32.82, 33.94]          | 33.96 [33.15, 34.41]          | 0.47 [0.06, 1.14]          |
| heavy   | webkit  | owner_to_usable (ms)       | 1414.37 [1327.66, 1537.37]    | 1448.96 [1341.71, 1550.72]    | 14.05 [-41.13, 115.02]     |
| heavy   | webkit  | project (ms)               | 289.81 [254.81, 306.21]       | 294.30 [232.76, 323.69]       | 4.31 [-25.23, 39.48]       |
| heavy   | webkit  | search (ms)                | 713.57 [677.35, 770.33]       | 718.02 [693.65, 743.88]       | -5.46 [-76.68, 51.24]      |
| heavy   | webkit  | today (ms)                 | 975.78 [944.82, 1034.29]      | 1030.68 [954.55, 1082.42]     | 48.13 [8.91, 100.94]       |
| heavy   | webkit  | upcoming (ms)              | 420.68 [304.31, 433.20]       | 310.48 [305.82, 454.10]       | -44.86 [-125.82, 149.79]   |

| Persona | Surface | Metric                     | 864593b9cb                    | 95ac2cee8c                    | Paired change              |
| ------- | ------- | -------------------------- | ----------------------------- | ----------------------------- | -------------------------- |
| extreme | webkit  | back_to_today (ms)         | 397.91 [292.77, 772.54]       | 400.62 [301.04, 443.64]       | 2.71 [-471.50, 145.71]     |
| extreme | webkit  | board (ms)                 | 423.65 [299.79, 545.73]       | 367.84 [330.19, 604.10]       | -9.49 [-177.90, 304.30]    |
| extreme | webkit  | board_drag_to_receipt (ms) | 727.13 [691.73, 1425.23]      | 789.39 [731.17, 887.27]       | 11.93 [-537.96, 114.40]    |
| extreme | webkit  | capture (ms)               | 238.81 [189.57, 638.98]       | 324.27 [185.16, 419.25]       | -42.96 [-314.71, 218.42]   |
| extreme | webkit  | complete_50 (ms)           | 26317.06 [25089.96, 32100.79] | 29584.88 [23655.24, 32487.34] | 386.55 [-3402.69, 6160.80] |
| extreme | webkit  | owner_pss (MiB)            | 39.01 [38.39, 39.40]          | 39.08 [38.43, 46.26]          | 0.27 [-0.82, 6.86]         |
| extreme | webkit  | owner_to_usable (ms)       | 2596.79 [2484.56, 4580.42]    | 2871.23 [2623.51, 3697.23]    | 89.24 [-883.20, 700.64]    |
| extreme | webkit  | project (ms)               | 483.02 [437.55, 1158.47]      | 478.12 [397.37, 586.41]       | 9.65 [-761.10, 60.22]      |
| extreme | webkit  | search (ms)                | 734.09 [645.19, 1347.73]      | 735.57 [727.91, 1043.51]      | -1.46 [-612.16, 176.99]    |
| extreme | webkit  | today (ms)                 | 1439.31 [1311.66, 2735.83]    | 1542.56 [1474.70, 2041.83]    | 40.24 [-855.93, 730.16]    |
| extreme | webkit  | upcoming (ms)              | 441.74 [289.94, 831.04]       | 365.11 [326.63, 575.56]       | -94.28 [-465.93, 215.42]   |

## Product costs

The unchanged `node scripts/measure-product-costs.mjs "$base" "$candidate" "$scratch/product-costs.json"` ran its standard three alternating observations on fresh profiles. Bundle graph bytes are deterministic. Dynamic rows show medians and ranges with paired changes, taking the within-process median across repeated MCP requests. DOM counts describe the measured project, not a render-time estimate. PID RSS measures only the attached process.

| Surface              | Metric                           | Main                                | Candidate                           | Paired change                |
| -------------------- | -------------------------------- | ----------------------------------- | ----------------------------------- | ---------------------------- |
| initial              | raw_bytes                        | 1022063                             | 1022918                             | 855                          |
| initial              | gzip_bytes                       | 291059                              | 291344                              | 285                          |
| optional             | raw_bytes                        | 18089980                            | 18089980                            | 0                            |
| optional             | gzip_bytes                       | 6033565                             | 6033574                             | 9                            |
| voice                | raw_bytes                        | 35388591                            | 35388591                            | 0                            |
| voice                | gzip_bytes                       | 10605829                            | 10605831                            | 2                            |
| connection           | total_completed_encoded_bytes    | 300828 [300828, 300828]             | 301109 [301109, 301109]             | 281 [281, 281]               |
| connection           | same_origin_static_encoded_bytes | 300828 [300828, 300828]             | 301109 [301109, 301109]             | 281 [281, 281]               |
| connection           | same_origin_api_encoded_bytes    | 0 [0, 0]                            | 0 [0, 0]                            | 0 [0, 0]                     |
| today                | total_completed_encoded_bytes    | 314214 [314210, 317122]             | 314493 [314491, 317403]             | 277 [-2629, 3193]            |
| today                | same_origin_static_encoded_bytes | 300810 [300810, 300810]             | 301091 [301091, 301091]             | 281 [281, 281]               |
| today                | same_origin_api_encoded_bytes    | 13404 [13400, 16312]                | 13402 [13400, 16312]                | -4 [-2910, 2912]             |
| quick_add_cumulative | total_completed_encoded_bytes    | 314214 [314210, 317122]             | 314493 [314491, 317403]             | 277 [-2629, 3193]            |
| quick_add_cumulative | same_origin_static_encoded_bytes | 300810 [300810, 300810]             | 301091 [301091, 301091]             | 281 [281, 281]               |
| quick_add_cumulative | same_origin_api_encoded_bytes    | 13404 [13400, 16312]                | 13402 [13400, 16312]                | -4 [-2910, 2912]             |
| quick_add_increment  | total_completed_encoded_bytes    | 0 [0, 0]                            | 0 [0, 0]                            | 0 [0, 0]                     |
| quick_add_increment  | same_origin_static_encoded_bytes | 0 [0, 0]                            | 0 [0, 0]                            | 0 [0, 0]                     |
| quick_add_increment  | same_origin_api_encoded_bytes    | 0 [0, 0]                            | 0 [0, 0]                            | 0 [0, 0]                     |
| one_page             | rows                             | 100 [100, 100]                      | 100 [100, 100]                      | 0 [0, 0]                     |
| one_page             | row_elements                     | 700 [700, 700]                      | 700 [700, 700]                      | 0 [0, 0]                     |
| one_page             | main_elements                    | 2927 [2927, 2927]                   | 2927 [2927, 2927]                   | 0 [0, 0]                     |
| one_page             | document_elements                | 3173 [3173, 3173]                   | 3173 [3173, 3173]                   | 0 [0, 0]                     |
| two_pages            | rows                             | 200 [200, 200]                      | 200 [200, 200]                      | 0 [0, 0]                     |
| two_pages            | row_elements                     | 1400 [1400, 1400]                   | 1400 [1400, 1400]                   | 0 [0, 0]                     |
| two_pages            | main_elements                    | 5827 [5827, 5827]                   | 5827 [5827, 5827]                   | 0 [0, 0]                     |
| two_pages            | document_elements                | 6073 [6073, 6073]                   | 6073 [6073, 6073]                   | 0 [0, 0]                     |
| initialize           | stdout_bytes                     | 532 [532, 532]                      | 532 [532, 532]                      | 0 [0, 0]                     |
| initialize           | pid_rss_bytes                    | 9203712 [8990720, 9269248]          | 9289728 [9224192, 9351168]          | 147456 [-45056, 299008]      |
| first_list           | stdout_bytes                     | 602820 [602820, 602820]             | 602820 [602820, 602820]             | 0 [0, 0]                     |
| first_list           | pid_rss_bytes                    | 18423808 [18210816, 18423808]       | 18698240 [18444288, 18706432]       | 274432 [20480, 495616]       |
| repeated_list        | stdout_bytes                     | 602820.0 [602820.0, 602820.0]       | 602820.0 [602820.0, 602820.0]       | 0 [0.0, 0.0]                 |
| repeated_list        | pid_rss_bytes                    | 18497536.0 [18231296.0, 18497536.0] | 18706432.0 [18518016.0, 18714624.0] | 208896.0 [20480.0, 483328.0] |
| MCP                  | tool_count                       | 75                                  | 75                                  | 0                            |

## Binary identity

| Artifact                            | Main SHA-256                                                       | Candidate SHA-256                                                  |
| ----------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `target/release/junban`             | `997b8cd693658f9bd81e0b6f748c29943ff8dfe9b34c9a9bced54785707d336d` | `eee980edc350b447312a9f86ae0750663e02b0644ea39db9dba5af8efec9ad61` |
| `target/release/junban-server`      | `464d8ae81865ff935426055a0c1c6dc741c639020f4a2e6e4807b7408c763f60` | `7c2d44d641197902d65c3ee0684b96aadcac8967c03dac99c393bd60768f7724` |
| `target/release/junban-plugin-host` | `6d4f3ef22525ef64daf4d1e1ad9e392a000e9c5e03428550b283a72c66c54ec9` | `6d4f3ef22525ef64daf4d1e1ad9e392a000e9c5e03428550b283a72c66c54ec9` |
| `target/release/junban-mcp`         | `a85b00bfd98a8005e29c900038d4b294f12a002648dc4a9d2b8d4343c8fc72aa` | `d034c476ccb6a76e8447d808c00f9e5e1c59ecaf4b4c38e4bfa55ae33effcb14` |
| `dist/.vite/manifest.json`          | `38deb718ca071cead9ddabe3badedf0d1ff55218e5503eb8a94364003f81268a` | `21088406b870f66d364fb21b9a1b5f81410487055271c2bf9e41c0d2658c3e4a` |
