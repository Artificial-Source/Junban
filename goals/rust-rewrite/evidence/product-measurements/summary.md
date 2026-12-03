# Matched product costs

On December 3, 2026 (UTC), we compared desktop `729cffe0c1c8685cf2cb8bf97a3522cc20c8c010` with product `9bd37c97e4eae92624556ead349010d2833d78e3` on the same Linux x86-64 host (kernel 7.0.0-44-generic, Intel Core i9-10850K @ 3.60 GHz, 20 logical CPUs). Both used the locked optimized Rust 1.100.0 server, MCP, CLI and plugin-host build; Node 26.13.1 and pnpm 12.23.0 built production assets. The browser was Chromium 159.0.8154.6. No native desktop process is included.

| Metric (bytes unless otherwise indicated)   | Desktop base |    Product | Product − base |
| ------------------------------------------- | -----------: | ---------: | -------------: |
| Main static closure, raw                    |      859,194 |    905,428 |        +46,234 |
| Main static closure, gzip                   |      215,895 |    231,282 |        +15,387 |
| Optional graph only, raw                    |   53,224,936 | 53,225,997 |         +1,061 |
| Optional graph only, gzip                   |   19,943,893 | 19,944,491 |           +598 |
| Shipped voice inventory, raw                |   54,825,513 | 54,825,513 |              0 |
| Shipped voice inventory, gzip               |   20,712,740 | 20,712,754 |            +14 |
| Cold connection, completed transfer         |      864,008 |    910,242 |        +46,234 |
| Cold Today, completed transfer              |      879,937 |    926,171 |        +46,234 |
| Quick Add, additional transfer              |            0 |          0 |              0 |
| 100 visible tasks: elements in row subtrees |          700 |        700 |              0 |
| 100 visible tasks: elements in main         |        2,423 |      2,425 |             +2 |
| 100 visible tasks: elements in document     |        2,598 |      2,651 |            +53 |
| 200 visible tasks: elements in row subtrees |        1,400 |      1,400 |              0 |
| 200 visible tasks: elements in main         |        4,823 |      4,825 |             +2 |
| 200 visible tasks: elements in document     |        4,998 |      5,051 |            +53 |
| Initialize: MCP stdout                      |          397 |        397 |              0 |
| Initialize: MCP process RSS                 |   12,963,840 | 10,579,968 |     -2,383,872 |
| First list: MCP stdout                      |      573,795 |    579,314 |         +5,519 |
| First list: MCP process RSS                 |   35,823,616 | 33,480,704 |     -2,342,912 |
| Repeated list: MCP stdout                   |      573,795 |    579,314 |         +5,519 |
| Repeated list: MCP process RSS              |   36,306,944 | 34,029,568 |     -2,277,376 |
| Listed tools (count)                        |           75 |         75 |              0 |
| Hosted cgroup: Warm median (MiB)            |       9.8281 |     9.8633 |        +0.0352 |
| Hosted cgroup: Warm maximum (MiB)           |      10.5078 |    10.4219 |        -0.0859 |
| Hosted cgroup: Peak maximum (MiB)           |      10.5078 |    10.4961 |        -0.0117 |

The 46,234-byte static increase was 42,510 bytes of JavaScript and 3,724 bytes of CSS; entry HTML size was unchanged. Today’s API transfer was 15,947 median bytes on both revisions. Quick Add opened without another completed transfer on either revision. The document added 53 elements at both page depths, not 53 per additional page. The MCP inventory had 75 tools on both revisions: its larger schema and descriptions cost 5,519 bytes per list. RSS is an observation for the attached MCP PID, not the Rust server or a platform-wide memory guarantee.

Browser and MCP figures are medians from three alternating runs per revision, with fresh profiles, disabled browser cache, three Today tasks, 201 project tasks and identical read/write scope. The 1-second idle observations recorded no off-origin request, optional AI/voice UI or voice asset request, execution request, worker start, or direct server child on either revision. Static gzip is calculated per file, not actual transfer encoding; the optional and voice inventories overlap. [Raw browser/MCP samples, tool inventories and graph files](paired.json).

The separate frozen hosted run used five fresh single-process server cgroups with production assets and the same 100-task workload on each revision. The hosted product sample is pinned to `2097f0fa9387c47e4427c3c07927fc521fced907`, before the focus and navigation styling change; its server SHA-256 is identical to the one in the updated browser measurements. The cgroup protocol was not rerun for that change. Every sample cleaned up and stayed below both limits: **24 MiB warm and 32 MiB peak**. Warm median growth was 0.0352 MiB, below the frozen regression threshold (the greater of 20% or 2 MiB). [Base samples](hosted-base.json) · [Product samples](hosted-candidate.json) · [Frozen protocol](../phase-1-hosted-memory-budget.md) · [Reproduction commands and metric definitions](../../../../docs/performance.md#matched-product-surface-measurements).
