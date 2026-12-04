# Startup and contention controls

No change to Tokio's default worker count. Using the same baseline release binary on both sides, compare the system default to `TOKIO_WORKER_THREADS=2`, starting a new owner over a private copy of the heavy database in each sample. Five AB/BA pairs; each process served the same authenticated warm requests and twelve bursts of six independent concurrent GETs (Today, Upcoming, catalog, settings, principal, profile). This is a mixed browser/API load, not the browser's exact startup waterfall. The Pomodoro child remained active and its launch clears the parent's environment. Values below are process medians [process min–max]; PSS excludes the child and is not a cgroup gate.

| Metric                                 |                   Default |               Two workers |
| -------------------------------------- | ------------------------: | ------------------------: |
| Spawn to first healthy HTTP read, ms   | 251.950 [251.319–257.863] | 254.100 [248.937–257.748] |
| Six concurrent reads, ms               |    27.075 [26.791–27.342] |    27.101 [26.657–27.815] |
| Owner PSS, KiB                         |    26,030 [25,786–26,114] |    24,958 [24,811–25,015] |
| Owner threads immediately after health |                        26 |                         8 |

The smaller pool saved about 1 MiB PSS, but startup and parallel read latency overlapped (paired deltas −4.585 to +5.868 ms and −0.607 to +0.740 ms). There is no evidence to justify constraining parallelism for all deployments. A single storage-instrumented heavy startup separately attributed 168.505 ms to SQLite's integrity check and 12.150 ms to the foreign-key check. Neither is optional; a fast health response that bypasses profile validation would change the recovery contract. Do not add the isolated SQLite timings to a different process's startup measurement.

Raw: `~/.cache/junban-overnight/OptServer/threads.json`, SHA-256 `fec02a81709edb6f002e01c538b7301538d4818667eea1b57d1367376a7eb3c2`; `OptStorage/base-heavy.trace`, SHA-256 `5af4189a657bc46909c7ab7250360f425d2dd5618ecf1320cc5f4a82e2c11cb2` (label 255). Build, machine and seed are as for [profile reads](profile.md). Replay under `junban-heavy`: `DIST="$S/dist" python3 "$S/measure.py" threads --pairs 5 --base "$S/base" --head "$S/base" --profile "$P/heavy/profile"`.
