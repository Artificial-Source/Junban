# Hosted static delivery

**Cold heavy Today:** precompressed static JS/CSS cuts the four initial bundle bodies by 716,181 bytes (74%). On shaped Chromium it also makes capture usable 580 ms sooner (median paired difference). No warm-navigation or WebKit-interactivity speedup is claimed.

Five alternating AB/BA pairs of release servers; private copies of the same heavy seed, Pomodoro enabled initially and confirmed active after both browsers; identical dist directory and decoded asset URLs/bytes on both sides. Fresh headed browser context, first navigation then a same-context revisit from `about:blank`. Heading = Today heading visible; usable = first real task's focus control available, then opening capture and typing into its textbox. Chromium CDP: 20 ms latency, 10 Mbit/s download and 5 Mbit/s upload; GTK WebKit: unshaped loopback. Times in ms, medians [range]. The candidate includes the earlier profile change; this is a binary-to-binary comparison, not separate latency estimates for headers and compression.

| Outcome                                                |         Baseline |       Candidate |
| ------------------------------------------------------ | ---------------: | --------------: |
| Cold Chromium, Today heading                           | 1178 [1138–1184] |   587 [557–600] |
| Cold Chromium, usable capture                          | 1327 [1286–1380] |   747 [716–799] |
| Cold WebKit, Today heading                             |   901 [786–1018] |   833 [585–942] |
| Cold WebKit, usable capture                            | 1159 [1092–1297] | 1163 [959–1288] |
| Revisit Chromium, Today heading                        |    244 [231–254] |   256 [253–294] |
| Revisit Chromium, usable capture                       |    425 [385–448] |   424 [393–466] |
| Revisit WebKit, usable capture                         |    639 [541–687] |   599 [580–678] |
| Cold initial JS/CSS encoded bytes, both engines        |          965,857 |         249,676 |
| Revisit initial JS/CSS transferred bytes, both engines |                0 |               0 |

Chromium's Today heading appeared later on all five revisits (paired median +24.8 ms, range +0.9…+44.0); usable-capture changes overlapped zero on both engines. Keep the unversioned shell revalidatable across deployments; baseline heuristic caching also sufficed for immediate repeat visits.

| Asset                                        | Identity bytes | gzip bytes |
| -------------------------------------------- | -------------: | ---------: |
| Main                                         |        598,731 |    152,270 |
| Runtime                                      |          1,116 |        627 |
| Shared JS                                    |        253,835 |     78,542 |
| CSS                                          |        112,175 |     18,237 |
| Capture entry (not in four-file Today total) |          6,317 |      2,504 |

Only entry-point JS/CSS and static imports are precompressed; no per-request compressor, API body compression, or lazy voice sidecars. Every companion has a byte-identical decoded sibling; package provenance records its derivation. Matched `.deb` control with identical native binaries and identity renderer assets: 48,529,866 → 48,785,146 package bytes (+255,280); unpacked file-byte sum 131,526,726 → 131,778,906 (+252,180). This isolates representation overhead; it is not a release signing/install test. See [hosted memory gates](memory.md).

Build/host details and baseline: [profile](profile.md). Raw `~/.cache/junban-overnight/OptServer/browser.json` SHA-256 `aee9e285e460729e797592ac8a6dfd2cb892fbc725a3d79c73ff6666f66093d3`, `package.json` `53a426f852e08de9bcfb4fc517edea7ce6d20c8ed3377f25ca28791efc8f3e19`. Replay under `junban-heavy`: `DIST="$S/dist" python3 "$S/measure.py" browser --pairs 5 --base "$S/base" --head "$S/head" --profile "$P/heavy/profile"`. See `browser.cjs` for sentinels and exact throttle; `package.py` for matched repack.
