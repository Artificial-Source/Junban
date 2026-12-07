# Performance review

## Revision-only profile reads — `1ee2cf2652`

AdvisorPerf independently reduced the five heavy pairs (smallest improvement 9.719 ms; control movement at most 0.098 ms), checked the fixture hash and ten active-plugin witnesses, and traced both handlers to the same stored global revision. **Signed off.**

1. A 16-byte response does not by itself establish semantic equality. **Covered:** the existing post-write and reminder-control-plane tests compare actual revisions; both handler paths read the same singleton column.
2. Do not turn the route result into an application, startup or MCP-session speedup. **Accepted:** the claim is restricted to warmed `GET /api/v1/profile` requests.
3. Alternative: a dedicated one-column revision method would avoid reading the event epoch but would add cross-crate plumbing; caching the revision would introduce restore and mutation invalidation. **Not adopted:** neither has a demonstrated incremental benefit. The existing singleton lookup needs no cache.

The profile A/B holds storage constant. A faster integrated catalog changes the counterfactual: do not add the isolated 9.873 ms profile delta to a storage-slice catalog speedup.

## Hosted entry precompression — `26230d767f`

Advisor requested equivalent release graphs, a non-blank usable sentinel, package size/provenance, content negotiation coverage, and absolute memory budgets. **Addressed:** same directory and decoded identities for both binaries; real row + capture input; matched package sizes and hash-verified companions; gzip/identity selection, HEAD/range/304 and caching coverage; phase results including failures in [memory](memory.md). Whole-directory compression adds lazy voice sidecars; dynamic compression shifts CPU/memory to the server; a reverse proxy alone would not cover a direct hosted owner. Replacing the existing confined static-file implementation with a generic directory service would require preserving its file-opening restrictions. Immediate revisits already transferred zero bundle bytes on both sides.

In round 1 the advisor found that the first timing ends at the Today heading, not the first task, and Pomodoro was checked active after both browsers, not before launch. **Fixed** the definitions and the revisit regression label in [static](static.md); the usable-capture sentinel does wait for a real task. The candidate also contains the profile change; latency is not attributed to headers versus encoding in isolation.

For the staged-download control, the advisor independently confirmed post-header transfer shrank in all five pairs but total backup time was worse in four, dominated by time before first byte. **Rejected** 64 KiB buffering and restored `ReaderStream::new`; no additive staged-send + storage gain. **Hardened** the private X11 benchmark launcher to clear `WAYLAND_SOCKET` as well as `WAYLAND_DISPLAY`, set the X11 GTK/Chromium backends, and use its own runtime directory.

**Advisor disposition:** no remaining code or evidence-label objection for `26230d767f` with corrected report `4fd8513f57`. Hold merge until the targeted Rust HTTP regression passes. This conditional sign-off does not clear temporal latency or the integrated release gates.

**Focused regression passed on `dcf4eec067`.** The first compile found an unqualified epoch constant in the test fixture; this test-only commit uses `SystemTime::UNIX_EPOCH`. Under `cargo test --locked -p junban-server --lib`, filter `static_bundle_encodings_share_a_url_but_not_lengths_or_cached_variants` passed 1/1; `http_bounds_static_` passed 2/2 including symlink rejection; `catalog_comments_relations_activity_undo_and_parsers` passed 1/1. Receipts: `~/.cache/junban-overnight/OptServer/test-{static-retest,static-existing,profile}.log`. The advisor's focused-check condition is satisfied; this is not a temporal gate pass.

**Final sign-off:** AdvisorPerf independently read all four passing receipts and signed off static delivery `26230d767f` with `4fd8513f57` and `dcf4eec067`. The latency claim is limited to shaped Chromium cold capture.
