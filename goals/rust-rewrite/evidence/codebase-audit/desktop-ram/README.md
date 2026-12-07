# Desktop RAM: matched RC and audit controls

**NOT MET today on both RC and audit.** With five fresh launches per package in one private GPU session, settled process-tree PSS was 255.5 MB on the RC and 255.6 MB on the audit (decimal MB, target 250 MB). The audit did not cause the ≈11 MB rise: the identical older RC package measured 244.2 MB earlier and 255.2 MB today. The variation is environmental page sharing, principally file-backed PSS. The exact system change is unknown. Physical-session confirmation remains with the owner.

| Package and condition                                                             |  Min MB | Median MB |  Max MB |
| --------------------------------------------------------------------------------- | ------: | --------: | ------: |
| [Historical RC `2b603c7`](../../rc-performance/2b603c7a80/desktop.json)           | 243.700 |   244.173 | 246.651 |
| Identical `2b603c7` package, matched session                                      | 252.799 |   255.192 | 255.513 |
| Exact-source RC `78c6d16`, matched session                                        | 254.693 |   255.499 | 256.037 |
| Audit `7eff722`, matched session                                                  | 253.287 |   255.621 | 255.929 |
| Identical audit package, short runtime path                                       | 253.325 |   255.079 | 255.392 |
| [Original audit failure, unchanged](../../rc-performance/7eff722634/desktop.json) | 255.091 |   255.652 | 256.321 |

The largest changes in the unchanged older package were median file PSS: +4.273 MB for the desktop, +4.125 MB for WebKit's web process, and +0.771 MB for its network process. The web process's anonymous PSS also rose 2.261 MB. Independent component medians do not sum exactly to the tree median. Compared in the same session, the audit executable was 1,408 bytes smaller than the RC executable, had the same linked libraries, and differed by only 0.122 MB in median tree PSS. Shortening the runtime path removed the accessibility socket warning, but the audit still missed the target. Historical reports do not identify which system process or shared library changed its page-sharing pattern.

The [20 launch rollups](samples.csv) retain process-tree PSS, components and render latency. The exact-source RC is a local optimized build, **not** claimed to be the executable from its CI run. The matched comparison alternated the RC and audit order per block, with one older reference launch per block; the short-path control used a separate compositor. Each installed package was verified, with equal-length trusted prefixes and an identical stopped two-task database, empty launch caches, a 1200×800 visible window and a ten-second settle. The sampler used the original `smaps_rollup` timing and a separate later read of named mappings. No physical seat, changed budget or sampling override was used.

For independent reanalysis, private scratch at `$HOME/.cache/junban-overnight/AuditLead/desktop-ram/` retains the complete named mappings and package/input pins, not tracked in Git:

| File                | SHA-256                                                            |
| ------------------- | ------------------------------------------------------------------ |
| `long-raw.json.gz`  | `74b394b96e81354a4d5f36294f848fe40455609af5ad81698662be162e3dadf8` |
| `short-raw.json.gz` | `06e3c9116526588ebf34474c33ddda6007bd74fae044db39b26696f9148a4f01` |
| `comparison.json`   | `fd483163dc4c201709c31e61f04990cbda4dfbe9a5d3ade95c87af10e08b66c7` |
