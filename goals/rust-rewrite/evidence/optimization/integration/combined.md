# Combined product measurements

Local measurements compare the clean baseline `d5537aa48752b25c89774869b9fbe8e07ff9fa73` with frozen product `5204bff090940c04157037c5618784c9a602e309`, not the later evidence-only commits. Runtime binaries and package artifacts were built before the measurement runs. [Per-change controls and tradeoffs](attribution.md) are separate; do not sum the isolated improvements.

## Release artifacts

These are exact byte counts from ordinary optimized Linux x64 builds, not samples of a latency distribution. The bundle rows come from `scripts/measure-product-costs.mjs --graph`. The optional and voice reachability sets overlap, so do not add them. An available asset is not necessarily downloaded by a user. Gzip estimates describe the graph, not a network capture.

| Artifact | Baseline bytes | Final bytes |
|---|---:|---:|
| Installable desktop deb | 49,552,840 | 39,596,968 |
| Initial renderer closure, raw / gzip | 966,816 / 249,259 | 968,840 / 249,983 |
| Optional renderer closure, raw / gzip | 53,236,694 / 19,948,706 | 35,745,214 / 10,705,231 |
| Voice closure, raw / gzip | 54,828,480 / 20,714,351 | 35,430,992 / 10,618,610 |
| Standalone hosted server | 44,240,888 | 44,283,128 |
| CLI | 45,986,552 | 46,003,704 |
| MCP | 47,293,304 | 47,309,048 |
| Native plugin host | 16,483,296 | 16,483,424 |

The deb shrank by 9,955,872 bytes. The initially reachable renderer grew by 2,024 raw / 724 gzip bytes; the reduction is in optional assets, with the separate offline voice replacement included in the combined product. No renderer startup speedup is implied. Final package preparation scanned the actual production `dist` (76 members including five archives) as well as the Tauri boot input, and the independent third-party source/notice verifier returned success. This does not by itself establish that a native installation boots or that every platform has the same package bytes.

Build manifests under `~/.cache/junban-overnight/`: `OptDesktop/base-inputs.json` SHA-256 `aa12a1ce220c6f1370526e024a5636fceaddbd8aa77f1052bb58527a18484f73`, `OptLead/combined-build/candidate-inputs.json` `25343d4a4bc7a85114803f3269adc627dbf6f948a58c4d3f71266a57eb6826bb` (final deb `b9c0fd091bb3d924a60aaf0a7ea09d84ada01165d9996e3642dcf04cd5b37327`). Graph receipts `OptLead/before-graph.json` / `OptLead/combined-build/graph.json`: `1f5275c32d608416211d8b32285751763fdab47c52e00f5bbad5f4049cc73458` / `abab1961b5ebcde10cabe4a98f6d89ac73f19557ea0c01671cd6bcd8ba934a0a`. Final production Vite manifest `d62910b0b34460e731e8d26d7d7497d098edb9d3685c57250ebb6ac20a85a672`.
