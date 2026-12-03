# Diagnosing the local-owner MCP memory failure

These are **builder diagnostics**, not the integrated candidate's R4 results. The [previous RC run](../19095e143b/README.md) failed the absolute 24 MiB warm ceiling. The one-process local owner retained separately expanded response trees after catalog discovery, including a second copy in the MCP adapter. Sharing those immutable trees in `0562655743617a8226515d28295271e4c1e98225` reduced anonymous memory. The [serialized CLI catalog and 75 MCP tool hashes](wire.json) did not change.

One diagnostic sample per binary, settled/peak cgroup memory in MiB: [Phase 8](p8.json) 26.188/26.828; [Wave 4](w4.json) 26.871/27.188; [prior RC](rc.json) 26.742/27.395; [corrected](fixed.json) 12.941/13.422. The prior RC and corrected sample had the same 0.617 MiB of file memory. Anonymous memory fell from 25.777 to 11.742 MiB. This is not a comparison of desktop PSS.

Diagnostic sources in order: `d57404d18f2bdd52f72edb94680395c8c227e496`, `a5200a362eb7d267dd87f02c8e192abef1cc17e9`, `19095e143b78c5c89053cf3e447154288e13fd23`, `0562655743617a8226515d28295271e4c1e98225`. Each JSON identifies the actual MCP binary by SHA-256.

The unchanged workload on the fix branch gave [raw](automation-raw.json) maxima of 13.4766 MiB warm and 13.7578 MiB peak across three local-owner samples. The raw relative owner-delta assertion still failed; the 24/32 MiB absolute bounds did not. The separate [matched-control run](automation-durable-state.json) accepted `durable-sqlite-state-growth` with both idle controls passing, a raw relative failure still visible and local-owner maxima of 13.375/13.5625 MiB. These reports are retained separately, not averaged.

The [frozen performance protocol](../../../../../docs/performance.md) permits an explicit `--accept-explained-owner-delta durable-sqlite-state-growth` **only** when the raw failure is confined to that relative check, matched idle controls pass, absolute 24/32 MiB limits pass, and the measured growth is attributable to durable SQLite/file-cache state. It is not an exception to an absolute ceiling, nor does the builder's disposition transfer to another run.
