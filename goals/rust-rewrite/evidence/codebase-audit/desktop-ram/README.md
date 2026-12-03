# Desktop R4: matched package and runtime-path controls

**The 250,000,000-byte gate still fails. The historical increase is predominantly environmental, not growth introduced by the audit.** The same optimized `2b603c7` Debian package that measured 244.173 MB now measures 255.192 MB. The audit and its immediate RC parent differ by just 0.122 MB between medians in the same session. Shortening the runtime path removes the ATK warning but does not restore the earlier footprint. No product change or budget adjustment is indicated by this comparison.

Settled summed PSS, decimal MB; five fresh launches per row:

| Package and condition                   |     Min |  Median |     Max |
| --------------------------------------- | ------: | ------: | ------: |
| Published `2b603c7`, historical         | 243.700 | 244.173 | 246.651 |
| Same `2b603c7` package, matched session | 252.799 | 255.192 | 255.513 |
| RC parent `78c6d16`, matched session    | 254.693 | 255.499 | 256.037 |
| Audit `7eff722`, matched session        | 253.287 | 255.621 | 255.929 |
| Same audit package, short runtime       | 253.325 | 255.079 | 255.392 |
| Original failing audit, unmodified      | 255.091 | 255.652 | 256.321 |

## What accounts for the difference?

The unchanged published package gained **11.019 MB** relative to its own historical median. For that same package, median **file PSS** rose 4.273 MB in `junban-desktop`, 4.125 MB in `WebKitWebProcess` and 0.771 MB in `WebKitNetworkProcess`; WebProcess anonymous PSS also rose 2.261 MB. Component medians are independent and need not add to the median of a tree. By contrast, audit minus its RC parent in the matched session is +0.117 MB, −0.038 MB and −0.028 MB of median file PSS in those respective processes.

The audit desktop executable is **1,408 bytes smaller** than its RC parent. Its linked-library list is unchanged. Shipped renderer JS and CSS are 146 and 42 bytes smaller. Total installed payload grew 471,785 bytes, predominantly other `.txt` files (+461,498 bytes), not a new executable dependency. There were no plugin-host or capture processes in the settled trees. The largest named mappings are the installed desktop executable, WebKit and JavaScriptCore, LLVM and NVIDIA's compiler library. `comparison.json` gives per-process median PSS by named mapping, including the accessibility libraries, fonts and font caches, and the largest paired-build mapping differences. A mapping's PSS may include anonymous copy-on-write pages: these buckets are **not** a substitute for kernel `Pss_File`.

The original published and audit private **compositor** logs each contained `atk-bridge: Couldn't listen on dbus server: Socket name too long`. The 82-byte `XDG_RUNTIME_DIR` session also warned. The 54-byte runtime did not; both used the same seed bytes, package and helpers. The short-runtime audit median differed by −0.542 MB, with overlapping ranges, and exceeded the target by 5.079 MB. The warning is not a sufficient explanation. Historical reports contain component rollups but not per-file page maps or host-wide page-sharing counts; they cannot identify which individual shared library or other process caused the historical difference. PSS apportions shared pages among their mappers and is not a binary-size measurement.

## Protocol and evidence

- One private GNOME Shell 50.1 Wayland session with GBM on `/dev/dri/renderD128`, 1920×1080 virtual monitor, no X11 and no physical session. Two-package order reversed every block; the byte-identical published reference was measured once per block, outside the pair. Each package ran five times. A second private compositor ran just the short-path control five times. The counterbalanced **within-session** comparison is the product test; the short-path comparison is a separate-session diagnostic.
- Each install was verified against its complete `.deb` payload in an independent, equally long, trusted dpkg prefix (47 path bytes). The RC CI workflow retained receipts, not installers: `78c6d16` was rebuilt locally from the exact source with `pnpm desktop build --bundles deb -- --locked` and Node 26.13.1, matching the audit's local production build. It is not claimed to be the byte-identical CI package. The 244.173 MB historical measurement was of `2b603c7`, **not** `78c6d16`.
- Same stopped synthetic two-task database, same seed CLI, empty per-launch caches and state, and the same profile path in each batch. The installed main window had to show both seed rows through AT-SPI, measure 1200×800 and have no weak-install banner or capture window. The unchanged `scripts/desktop-qa/accounting.py` measured the exclusive subreaper tree from `smaps_rollup` after the original ten-second settle. A separate read of `smaps` followed that authoritative snapshot, before the window-only image. No package-policy or WebKit debugging environment override was used. All runs used the serialized 8G wrapper.
- [Comparison](comparison.json): exact package, executable, report and seed pins; ranges, component medians, per-block audit-minus-RC differences, named file mappings and on-disk size groups. [Long-runtime samples](long-raw.json.gz) and [short-runtime samples](short-raw.json.gz): gzip-compressed JSON containing render and settle process inventories, shot hashes, and named mapping totals in bytes with column order in `map_fields`. Temporary and anonymous path names are grouped; system library names are retained. The raw inputs can be read with `gzip -dc` and `jq`.
- [Historical published report](../../rc-performance/2b603c7a80/desktop.json). The earlier audit failure and its report were not changed. Neither the absolute failure nor the missing historical per-file data is waived by this attribution.
