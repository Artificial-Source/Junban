# Reproducible comparison inputs

Generator: `scripts/optimization/personas.py` at `b819e3d3c5`. Seed **739**, anchor **2026-12-03**. Data preparation used the release server with SHA-256 `9a076b3ec4ae3b89d55967c798a1a03dc0b90d08ffc82ce987aff336adbc5ee6`, not a timed server. Every import had a warning-free preview, a fingerprint-bound apply and an exact receipt count; each completed batch's affected IDs matched its imported IDs. Both board sections were independently paged and counted. Pomodoro reached active state on the heavy and extreme profiles before shutdown. No SQL writes, copied credentials or synthetic HTTP responses were used.

| Profile | Pending / completed | Projects / tags | Board cards | SQLite bytes | Manifest SHA-256                                                   |
| ------- | ------------------: | --------------: | ----------: | -----------: | ------------------------------------------------------------------ |
| Light   |            200 / 40 |         10 / 15 |          20 |    1,163,264 | `85fa22535d9b8d1e4c33a969d4903e7aa2af0040e4a5e44deea29fbfbbdc7399` |
| Heavy   |      5,000 / 20,000 |        80 / 300 |         250 |   76,926,976 | `0f014bb5065867d30966126c0e14ff4ff9d10057581108df21637e4e943d8d74` |
| Extreme |     80,000 / 20,000 |       160 / 300 |         800 |  208,486,400 | `d1938f363a4dbbb664de027d2c5bc012fc8342497879f58fe7986a2d4f000329` |

On the measurement host, the immutable inputs are under `~/.cache/junban-overnight/OptLead/personas/{light,heavy,extreme}/`. Each `manifest.json` pins import content, the database and any bundled plugin package. Copy the stopped `profile/` to a new private directory before starting any owner. The fixed seed reproduces the task content, **not** product-generated random IDs, commit timestamps or database bytes. Compare copies of the same published inputs. Due dates span past and future days, while completions cluster around generation time. Do not infer longitudinal Stats performance from this corpus. See the [workload commands](../../../../../docs/performance.md#comparing-everyday-workflows).
