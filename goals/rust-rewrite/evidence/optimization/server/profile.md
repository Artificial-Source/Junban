# Profile revision lookup

`GET /api/v1/profile` returns only the global revision. It previously opened a catalog transaction, loaded every project, tag, section, template, saved filter and project-progress count, and discarded them. Use the existing singleton sync-state read instead. Both paths read `app_state.global_revision` on the sole SQLite worker. No new query, cache, endpoint, schema, privilege, or response shape. This improves consumers of profile metadata (including `junban://profile`); it is not a claim about time to first paint.

Five paired optimized owner processes per side, AB/BA alternating. Each process used a fresh clone of the same stopped heavy persona (5,000 pending, 20,000 complete, 80 projects, 300 tags, 250 board cards; Pomodoro active). The sample is the median of eight authenticated HTTP/1.1 GETs over one persistent loopback connection, through body completion. Brackets are the min–max of the five process medians, not request percentiles.

| Operation                    |           Baseline ms |        Candidate ms |          Paired change ms | Body bytes |
| ---------------------------- | --------------------: | ------------------: | ------------------------: | ---------: |
| Profile revision             | 10.008 [9.863–10.024] | 0.136 [0.124–0.165] | −9.873 [−9.899 to −9.719] |    16 → 16 |
| Unchanged sync-state control |   0.189 [0.171–0.218] | 0.126 [0.118–0.156] | −0.058 [−0.098 to −0.029] |    69 → 69 |

Linux 7.0.0-44-generic x86_64, i9-10850K, rustc 1.100.0; `cargo build --locked --release -p junban-server`, default features, no profile overrides. The AB binaries were built in `opt-server` starting at `d5537aa487`; the candidate also contained the independent static-file handler, which neither measured API route enters. `~/.cache/junban-overnight/OptServer/` contains `base` (`8f39be4721eed527ec91c86a45a8c81b021e12a322a25ceb1efe50c2008fd1d3`), `head` (`e2113acb7447956d52ed1f5e0d845d8b3bd3789b789a9e2cf46db6453baa21be`) and raw `profile.json` (`af18e5a39e1852b052e2e2a4812b877bef62c144a0cd60f7d6ed123607493c3d`). Seed SQLite SHA-256 `21bd7ebf1032bff25d6a3f6ee5ef6fd16509f805bf79ebc2d471eb24771141b0`.

Replay under `junban-heavy`: `DIST="$S/dist" python3 "$S/measure.py" profile --pairs 5 --base "$S/base" --head "$S/head" --profile "$P/heavy/profile"` (`S` is the server scratch directory above; `P` is the adjacent `OptLead/personas`). Existing integration assertions compare profile revision against both catalog revision after writes and user-event revision before/after reminder control-plane writes.
