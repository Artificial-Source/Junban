# Automation performance review

**Dispatch — `51abd11b85`, signed off by AdvisorPerf for attached CLI.** The advisor independently reduced the ten heavy arms and confirmed the median paired 100-command saving of 0.768 s (0.566–0.948), identical ordered task IDs and separate server/plugin processes. No blocking or important finding.

- **Fixed claim scope:** attached comparisons hold the external owner constant; the no-owner command starts its own owner. Its first-call spread can dominate a 100-command total. No no-owner total, MCP speed, owner-RSS or R4 improvement is claimed.
- **Verified wire/policy:** the compiled mapping shares the checked parser, exclusion list and wrapper policy. Live MCP authorization is unchanged. The complete CLI catalog, scoped MCP catalog and destructive/unknown controls matched both releases.
- **Improved session checks:** MCP validates the baseline search page's ordered IDs and reads back all 25 exact IDs after each bulk change. Search and list are not inferred from result size alone.
- **Other approaches:** lazy per-operation schema building still reparses the 539,756-byte artifact on every process launch. A [Cargo build script](https://doc.rust-lang.org/cargo/reference/build-scripts.html) removes that work without keeping a second handwritten transport table. Skipping the pinned probe changes the authority contract; it was rejected. Tokio worker count is a separate experiment.
- **Closed no-owner equivalence:** AdvisorPerf checked first and repeat no-owner output after the timing matrix; the entire result, ordered IDs and revision matched the original. This addresses correctness without broadening the speed claim.
