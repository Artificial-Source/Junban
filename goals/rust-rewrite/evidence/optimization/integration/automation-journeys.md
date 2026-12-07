# CLI, MCP and data recovery journeys

Five independent release-owner launch pairs per persona and surface, [exact product builds](combined.md). Each arm used a new copy of the same stopped profile; order alternated. CLI calls start a client process, MCP uses a persistent stdio session, and recovery includes a post-restart data witness (the restore response timing itself ends before restart). Operations within a launch are not additional independent samples. Tables give median [minimum, maximum] per arm and matched paired changes. Units are in each row.

## Light · HTTP, CLI and MCP

| Operation           |             Baseline |                Final | Paired final − baseline |
| ------------------- | -------------------: | -------------------: | ----------------------: |
| api_miss (ms)       |    0.32 [0.31, 0.37] |    0.36 [0.35, 0.39] |       0.04 [0.01, 0.05] |
| api_project (ms)    |    0.86 [0.85, 0.93] |    0.44 [0.44, 0.47] |    -0.42 [-0.46, -0.41] |
| api_search (ms)     |    0.37 [0.37, 0.44] |    0.38 [0.37, 0.40] |      0.01 [-0.05, 0.03] |
| api_today (ms)      |    1.88 [1.83, 2.03] |    0.74 [0.72, 0.74] |    -1.14 [-1.29, -1.11] |
| cli_today (ms)      | 45.17 [44.83, 45.75] | 36.12 [35.86, 36.69] |    -9.13 [-9.83, -8.31] |
| mcp_bulk_25 (ms)    |    6.41 [6.34, 6.67] |    6.27 [6.19, 6.48] |     -0.18 [-0.39, 0.13] |
| mcp_initialize (ms) |    3.13 [3.10, 3.32] |    3.11 [3.11, 3.22] |     -0.02 [-0.18, 0.11] |
| mcp_list (ms)       |    2.10 [2.05, 2.56] |    1.50 [1.47, 1.51] |    -0.58 [-1.09, -0.55] |
| mcp_pss (MiB)       | 19.38 [18.77, 19.56] | 19.39 [19.23, 19.57] |      0.01 [-0.16, 0.78] |
| mcp_search (ms)     |    0.46 [0.42, 0.50] |    0.47 [0.43, 0.49] |      0.00 [-0.03, 0.05] |
| owner_pss (MiB)     | 20.53 [20.02, 20.58] | 21.59 [21.36, 21.65] |       1.05 [0.83, 1.57] |

Raw `~/.cache/junban-overnight/OptLead/jfinal-light-automation/samples.jsonl`: `6bf20ca38635579cd96f4518c90d628f8f28f7d93926e3534bde6e37b2a60c76`.

## Light · export, backup and restore

| Operation       |                Baseline |                 Final | Paired final − baseline |
| --------------- | ----------------------: | --------------------: | ----------------------: |
| backup (ms)     |    73.35 [72.23, 74.50] | 59.90 [59.42, 330.82] | -12.39 [-13.87, 257.47] |
| export (ms)     |       7.50 [7.42, 7.69] |     3.76 [3.44, 4.83] |    -3.81 [-4.06, -2.67] |
| owner_pss (MiB) |    19.16 [18.90, 19.39] |  21.38 [21.35, 21.42] |       2.21 [2.00, 2.45] |
| restore (ms)    | 115.60 [113.45, 122.14] |  94.45 [93.83, 98.39] | -21.15 [-26.93, -15.05] |

Raw `~/.cache/junban-overnight/OptLead/jfinal-light-data/samples.jsonl`: `7df4df4c064e469649db96f94642faea7f21a5591a3cc8973aeeaacee8e9ec8c`.

## Heavy · HTTP, CLI and MCP

| Operation           |             Baseline |                Final | Paired final − baseline |
| ------------------- | -------------------: | -------------------: | ----------------------: |
| api_miss (ms)       |    4.57 [4.53, 4.64] |    4.60 [4.59, 4.65] |      0.05 [-0.04, 0.07] |
| api_project (ms)    |    1.66 [1.64, 1.71] |    0.60 [0.58, 0.60] |    -1.08 [-1.12, -1.04] |
| api_search (ms)     |    4.17 [4.07, 4.25] |    4.08 [4.06, 4.10] |     -0.08 [-0.18, 0.04] |
| api_today (ms)      |    2.61 [2.57, 2.65] |    1.46 [1.44, 1.48] |    -1.16 [-1.18, -1.10] |
| cli_today (ms)      | 45.71 [45.55, 46.21] | 36.89 [36.85, 37.29] |    -8.77 [-9.36, -8.43] |
| mcp_bulk_25 (ms)    |    6.40 [6.18, 6.64] |    6.22 [6.20, 6.43] |     -0.00 [-0.41, 0.02] |
| mcp_initialize (ms) |    3.23 [3.15, 3.30] |    3.09 [3.06, 3.17] |    -0.08 [-0.24, -0.06] |
| mcp_list (ms)       |    2.75 [2.74, 2.88] |    2.12 [2.10, 2.15] |    -0.63 [-0.78, -0.60] |
| mcp_pss (MiB)       | 19.07 [18.85, 19.24] | 19.35 [18.89, 19.88] |      0.32 [-0.35, 0.67] |
| mcp_search (ms)     |    4.36 [4.27, 4.43] |    4.32 [4.29, 4.35] |     -0.02 [-0.13, 0.04] |
| owner_pss (MiB)     | 25.76 [25.58, 25.88] | 26.85 [26.74, 26.99] |       1.12 [0.90, 1.37] |

Raw `~/.cache/junban-overnight/OptLead/jfinal-heavy-automation/samples.jsonl`: `d7347ef05206f5fb086b91731258ec8499936a366e71730a4f0fcc1e54da8b70`.

## Heavy · export, backup and restore

| Operation       |                   Baseline |                      Final |       Paired final − baseline |
| --------------- | -------------------------: | -------------------------: | ----------------------------: |
| backup (ms)     | 2846.94 [2815.33, 3047.20] | 1431.34 [1417.80, 2008.03] | -1404.18 [-1462.03, -1039.17] |
| export (ms)     | 4206.73 [4117.33, 4214.90] |    132.96 [131.85, 136.51] | -4071.09 [-4082.21, -3980.82] |
| owner_pss (MiB) |       25.15 [24.93, 25.33] |       25.23 [24.94, 25.41] |            0.08 [-0.03, 0.24] |
| restore (ms)    | 4335.50 [4282.69, 6863.25] | 2103.89 [2095.98, 5754.34] | -2231.97 [-2264.93, -1108.91] |

Raw `~/.cache/junban-overnight/OptLead/jfinal-heavy-data/samples.jsonl`: `15cb42d1ed0d0f85511d4e99b68aae491bba9ffb3de9e836cda7303866c14e2c`.

## Extreme · HTTP, CLI and MCP

| Operation           |             Baseline |                Final | Paired final − baseline |
| ------------------- | -------------------: | -------------------: | ----------------------: |
| api_miss (ms)       | 16.26 [16.18, 16.40] | 16.39 [16.31, 16.69] |      0.13 [-0.09, 0.51] |
| api_project (ms)    |    1.82 [1.78, 1.84] |    0.71 [0.70, 0.72] |    -1.10 [-1.12, -1.07] |
| api_search (ms)     | 14.38 [14.36, 14.54] | 14.60 [14.50, 14.66] |       0.15 [0.04, 0.28] |
| api_today (ms)      | 12.67 [12.60, 12.82] | 11.60 [11.50, 11.67] |    -1.11 [-1.29, -1.00] |
| cli_today (ms)      | 55.96 [55.62, 56.26] | 47.12 [46.85, 47.35] |    -8.62 [-9.24, -8.42] |
| mcp_bulk_25 (ms)    |    7.84 [7.68, 8.02] |    7.72 [7.65, 7.79] |     -0.17 [-0.23, 0.03] |
| mcp_initialize (ms) |    3.16 [3.12, 3.33] |    3.20 [3.10, 3.24] |      0.05 [-0.24, 0.11] |
| mcp_list (ms)       | 13.02 [12.96, 13.25] | 12.37 [12.28, 12.40] |    -0.63 [-0.91, -0.59] |
| mcp_pss (MiB)       | 18.88 [18.80, 19.02] | 18.85 [18.63, 18.98] |     -0.08 [-0.39, 0.15] |
| mcp_search (ms)     | 14.71 [14.58, 14.83] | 14.74 [14.69, 14.85] |      0.11 [-0.10, 0.13] |
| owner_pss (MiB)     | 25.88 [25.63, 26.20] | 26.77 [26.65, 26.92] |       1.04 [0.59, 1.10] |

Raw `~/.cache/junban-overnight/OptLead/jfinal-extreme-automation/samples.jsonl`: `b0121cb241c32d25336d803f388f182b70f04014e83176240f6e2da42550b63d`.

## Extreme · export, backup and restore

| Operation       |                      Baseline |                      Final |          Paired final − baseline |
| --------------- | ----------------------------: | -------------------------: | -------------------------------: |
| backup (ms)     | 18660.74 [14486.53, 31399.59] | 3896.68 [3822.12, 4177.42] | -14498.68 [-27505.77, -10664.41] |
| export (ms)     | 60474.63 [58371.28, 63253.32] |    537.19 [529.64, 544.38] | -59940.53 [-62712.07, -57841.65] |
| owner_pss (MiB) |          24.88 [24.71, 25.59] |       23.58 [23.27, 25.33] |              -1.14 [-1.61, 0.25] |
| restore (ms)    | 31489.07 [18418.23, 33918.02] | 5907.59 [5845.98, 5946.72] | -25581.48 [-28056.16, -12572.25] |

Raw `~/.cache/junban-overnight/OptLead/jfinal-extreme-data/samples.jsonl`: `405059b641e9060711d2a140261cec7949268a076313a659f46c0ef89027a74a`.
