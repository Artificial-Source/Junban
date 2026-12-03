# Junban Documentation

This directory contains canonical documentation for the active Rust implementation.

## Start here

- [`../AGENTS.md`](../AGENTS.md): agent and contributor quick start
- [`../CLAUDE.md`](../CLAUDE.md): product and development direction
- [`../PLANS.md`](../PLANS.md): planning and review standard
- [`../CONTRIBUTING.md`](../CONTRIBUTING.md): contribution workflow and local checks
- [`../SECURITY.md`](../SECURITY.md): vulnerability reporting
- [`../goals/rust-rewrite/execplan.md`](../goals/rust-rewrite/execplan.md): live phased rewrite plan
- [`../goals/rust-rewrite/evidence/baseline-memory.md`](../goals/rust-rewrite/evidence/baseline-memory.md): initial hosted-memory evidence
- [`../goals/rust-rewrite/evidence/phase-1-hosted-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-1-hosted-benchmark-protocol.md): Phase 1 hosted-server measurement protocol
- [`../goals/rust-rewrite/evidence/phase-1-hosted-vertical-slice.md`](../goals/rust-rewrite/evidence/phase-1-hosted-vertical-slice.md): Phase 1 outcome and validation
- [`../goals/rust-rewrite/evidence/phase-1-hosted-memory-budget.md`](../goals/rust-rewrite/evidence/phase-1-hosted-memory-budget.md): measured result and frozen memory ceiling
- [`../goals/rust-rewrite/evidence/phase-1-tailnet-dogfood/report.md`](../goals/rust-rewrite/evidence/phase-1-tailnet-dogfood/report.md): real private-HTTPS dogfood evidence
- [`../goals/rust-rewrite/evidence/phase-2-context-map.md`](../goals/rust-rewrite/evidence/phase-2-context-map.md): Phase 2 contract and frozen 10,000-task scale protocol
- [`../goals/rust-rewrite/evidence/phase-2-outcome.md`](../goals/rust-rewrite/evidence/phase-2-outcome.md): delivered behavior, validation, memory and latency summary
- [`../goals/rust-rewrite/evidence/phase-2-review-ledger.md`](../goals/rust-rewrite/evidence/phase-2-review-ledger.md): material Phase 2 findings and their regression evidence
- [`../goals/rust-rewrite/evidence/phase-2-hosted-memory.json`](../goals/rust-rewrite/evidence/phase-2-hosted-memory.json): authoritative five-sample hosted-memory result
- [`../goals/rust-rewrite/evidence/phase-2-scale-bench.json`](../goals/rust-rewrite/evidence/phase-2-scale-bench.json): authoritative 10,000-task performance result
- [`../goals/rust-rewrite/evidence/phase-3-outcome.md`](../goals/rust-rewrite/evidence/phase-3-outcome.md): Phase 3 recurrence, reminders, planning, validation, and performance outcome
- [`../goals/rust-rewrite/evidence/phase-3-review-ledger.md`](../goals/rust-rewrite/evidence/phase-3-review-ledger.md): material Phase 3 findings and their regression evidence
- [`../goals/rust-rewrite/evidence/phase-3-temporal-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-3-temporal-benchmark-protocol.md): Phase 3 temporal workload protocol and result
- [`../goals/rust-rewrite/evidence/phase-3-temporal-bench.json`](../goals/rust-rewrite/evidence/phase-3-temporal-bench.json): authoritative temporal memory, latency, and scheduler result
- [`../goals/rust-rewrite/evidence/phase-4-data-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-4-data-benchmark-protocol.md): Phase 4 export/backup/restore data-operation protocol
- [`../goals/rust-rewrite/evidence/phase-4-data-bench.json`](../goals/rust-rewrite/evidence/phase-4-data-bench.json): accepted 10,000-task Phase 4 data-operation evidence
- [`../goals/rust-rewrite/evidence/phase-4-outcome.md`](../goals/rust-rewrite/evidence/phase-4-outcome.md): Phase 4 acceptance, validation, performance, dogfood, and review outcome
- [`../goals/rust-rewrite/evidence/phase-4-review-ledger.md`](../goals/rust-rewrite/evidence/phase-4-review-ledger.md): closed Phase 4 database, security, UI, and dogfood findings
- [`../goals/rust-rewrite/evidence/phase-4-dogfood/report.md`](../goals/rust-rewrite/evidence/phase-4-dogfood/report.md): production-build backup/restore and Settings dogfood evidence
- [`../goals/rust-rewrite/evidence/phase-5-context-map.md`](../goals/rust-rewrite/evidence/phase-5-context-map.md): approved CLI/MCP authority, credential, catalog, lifecycle, and evidence contract
- [`../goals/rust-rewrite/evidence/phase-5-conformance-protocol.md`](../goals/rust-rewrite/evidence/phase-5-conformance-protocol.md): frozen 17-revision CLI/MCP conformance corpus (immutable Phase 5 authority)
- [`../goals/rust-rewrite/evidence/phase-6-conformance-protocol.md`](../goals/rust-rewrite/evidence/phase-6-conformance-protocol.md): Phase 6 schema-v6 head rerun of the same 17-revision corpus
- [`../goals/rust-rewrite/evidence/phase-6-enabled-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-6-enabled-benchmark-protocol.md): Phase 6 enabled local-mock chat/tool/STT/TTS release benchmark protocol
- [`../goals/rust-rewrite/evidence/phase-5-automation-benchmark-protocol.md`](../goals/rust-rewrite/evidence/phase-5-automation-benchmark-protocol.md): frozen CLI/MCP latency, memory, lifecycle, and no-Node budgets
- [`../goals/rust-rewrite/evidence/phase-5-review-ledger.md`](../goals/rust-rewrite/evidence/phase-5-review-ledger.md): closed credential-security, catalog, MCP, and human-output findings
- [`../goals/rust-rewrite/evidence/phase-5-conformance.json`](../goals/rust-rewrite/evidence/phase-5-conformance.json): authoritative Phase 5 cross-surface corpus result (immutable)
- [`../goals/rust-rewrite/evidence/phase-6-conformance.json`](../goals/rust-rewrite/evidence/phase-6-conformance.json): Phase 6 schema-v6 cross-surface corpus result
- [`../goals/rust-rewrite/evidence/phase-5-automation-bench.json`](../goals/rust-rewrite/evidence/phase-5-automation-bench.json): authoritative automation latency, memory, lifecycle, and cleanup result
- [`../goals/rust-rewrite/evidence/phase-5-dogfood/report.md`](../goals/rust-rewrite/evidence/phase-5-dogfood/report.md): native CLI and MCP dogfood evidence
- [`../goals/rust-rewrite/evidence/phase-5-outcome.md`](../goals/rust-rewrite/evidence/phase-5-outcome.md): Phase 5 acceptance, validation, performance, dogfood, and review outcome
- [`../goals/rust-rewrite/evidence/phase-6-context-map.md`](../goals/rust-rewrite/evidence/phase-6-context-map.md): frozen AI/voice authority, provider, persistence, security, interface, dependency, and evidence plan
- [`../goals/rust-rewrite/evidence/phase-6-wave-1.md`](../goals/rust-rewrite/evidence/phase-6-wave-1.md): schema-v6 typed AI/voice persistence and private secret-authority evidence
- [`../goals/rust-rewrite/evidence/phase-6-provider-adapters.md`](../goals/rust-rewrite/evidence/phase-6-provider-adapters.md): Wave 2 provider registry, adapters, model discovery, retry/cancel, and speech-contract evidence
- [`../goals/rust-rewrite/evidence/phase-6-wave-3.md`](../goals/rust-rewrite/evidence/phase-6-wave-3.md): Wave 3 application wiring, lazy lifecycle, operator configuration/model-discovery API, and durable session/message/memory HTTP evidence
- [`../goals/rust-rewrite/evidence/phase-6-wave-4.md`](../goals/rust-rewrite/evidence/phase-6-wave-4.md): completed preserved React AI/voice, browser/cloud/local speech, immutable visual, browser-functional, accessibility, and reviewed frontend boundary
- [`../goals/rust-rewrite/evidence/phase-6-wave-4c.md`](../goals/rust-rewrite/evidence/phase-6-wave-4c.md): bounded lazy Rust cloud speech adapters, lifecycle, routes, CSP, and deterministic provider evidence
- [`../goals/rust-rewrite/evidence/phase-6-wave-5-local-voice-acceptance-protocol.md`](../goals/rust-rewrite/evidence/phase-6-wave-5-local-voice-acceptance-protocol.md): opt-in real-browser hash-verified Whisper/Kokoro/Piper acceptance protocol and result
- [`../goals/rust-rewrite/evidence/phase-6-review-ledger.md`](../goals/rust-rewrite/evidence/phase-6-review-ledger.md): Phase 6 specialist findings and closure evidence
- [`../goals/rust-rewrite/evidence/phase-6-legacy-visual-baseline/README.md`](../goals/rust-rewrite/evidence/phase-6-legacy-visual-baseline/README.md): independent legacy-rendered Phase 6 AI/voice visual authorities and manifest
- [`../goals/rust-rewrite/evidence/phase-7-context-map.md`](../goals/rust-rewrite/evidence/phase-7-context-map.md): Phase 7 portable-plugin authority, package/trust, runtime, persistence, UI, hostile-test, and evidence contract
- [`../goals/rust-rewrite/evidence/phase-7-package-contract.md`](../goals/rust-rewrite/evidence/phase-7-package-contract.md): exact JBP1/JRI1 framing, manifest, trust, permissions, dependency, import-validation, registry and publication authority
- [`../goals/rust-rewrite/evidence/phase-7-wit-contract.md`](../goals/rust-rewrite/evidence/phase-7-wit-contract.md): exact Component Model world composition, typed host/guest interfaces, effects, events, declarative UI and runtime-profile import authority
- [`../goals/rust-rewrite/evidence/phase-7-schema-contract.md`](../goals/rust-rewrite/evidence/phase-7-schema-contract.md): exact schema-v7 plugin generations, grants, settings/KV, event cursor, invocation, restore, and package reconciliation authority
- [`../goals/rust-rewrite/evidence/phase-7-host-placement-adr.md`](../goals/rust-rewrite/evidence/phase-7-host-placement-adr.md): accepted Wave 0 host-placement ADR, retained child boundary, and frozen active gates
- [`../goals/rust-rewrite/evidence/phase-7-host-placement.json`](../goals/rust-rewrite/evidence/phase-7-host-placement.json): authoritative clean idle-host five-sample placement measurements and manual architecture-acceptance metadata
- [`../goals/rust-rewrite/evidence/phase-7-sdk-matched-release-protocol.md`](../goals/rust-rewrite/evidence/phase-7-sdk-matched-release-protocol.md): exact Wave 1 default-versus-feature-off optimized server linkage and memory protocol
- [`../goals/rust-rewrite/evidence/phase-7-sdk-matched-release.json`](../goals/rust-rewrite/evidence/phase-7-sdk-matched-release.json): accepted clean exact-commit five-sample SDK matched-release measurements
- [`../goals/rust-rewrite/evidence/phase-7-wave-1-sdk-outcome.md`](../goals/rust-rewrite/evidence/phase-7-wave-1-sdk-outcome.md): accepted SDK/package/WIT/review/memory subgate and schema-v7 authorization
- [`../goals/rust-rewrite/evidence/phase-7-wave-1-slice-b.md`](../goals/rust-rewrite/evidence/phase-7-wave-1-slice-b.md): accepted normalized plugin persistence, atomic effect, invocation, receipt, health and staged-package authority
- [`../goals/rust-rewrite/evidence/phase-7-wave-2-plan.md`](../goals/rust-rewrite/evidence/phase-7-wave-2-plan.md): hostile child-runtime slices, patched Wasmtime LTS decision and Wave 2 validation boundary
- [`../goals/rust-rewrite/evidence/phase-7-wave-2-slice-2a.md`](../goals/rust-rewrite/evidence/phase-7-wave-2-slice-2a.md): isolated child, strict private-protocol, exact dependency, process, and audit evidence
- [`../goals/rust-rewrite/evidence/phase-7-process-memory-calibration-plan.md`](../goals/rust-rewrite/evidence/phase-7-process-memory-calibration-plan.md): exact Linux/macOS/Windows child process-memory campaign, raw JSON authorities, macOS cap blocker, and pending hostile-cap protocol
- [`../goals/rust-rewrite/evidence/phase-7-wave-5-protocol.md`](../goals/rust-rewrite/evidence/phase-7-wave-5-protocol.md): accepted SDK/signing, reference-package, dogfood, cross-platform, clean-candidate, and separate default/Rust/TypeScript closure protocol
- [`../goals/rust-rewrite/evidence/phase-7-outcome.md`](../goals/rust-rewrite/evidence/phase-7-outcome.md): accepted Phase 7 scope, final review findings, exact dogfood/CI authority, benchmark results, limitations, and later obligations
- [`../goals/rust-rewrite/evidence/wave-2-quality.md`](../goals/rust-rewrite/evidence/wave-2-quality.md): quality regressions, cross-surface checks and explicit carry-forward decisions
- [`../goals/rust-rewrite/evidence/phase-7-review-ledger.md`](../goals/rust-rewrite/evidence/phase-7-review-ledger.md): Phase 7 specialist findings and closure evidence
- [`../goals/rust-rewrite/evidence/phase-7-legacy-visual-baseline/README.md`](../goals/rust-rewrite/evidence/phase-7-legacy-visual-baseline/README.md): independent legacy-rendered Phase 7 Extensions/plugin visual authorities and manifest
- [`../goals/rust-rewrite/evidence/wave-4-product.md`](../goals/rust-rewrite/evidence/wave-4-product.md): capture and recovery behavior, plugin author trials, scoped automation, and hosted product measurements
- [`../dogfood-output/phase-2/report.md`](../dogfood-output/phase-2/report.md): Phase 2 browser and recovery dogfood findings
- [`performance.md`](performance.md): hosted memory and scale harness commands

## Foundation docs

- [`architecture.md`](architecture.md): workspace boundaries and runtime ownership
- [`security.md`](security.md): standing security posture and supply-chain policy
- [`ai-and-voice.md`](ai-and-voice.md): optional cloud AI chat, tools/approvals, and browser-local or cloud speech
- [`plugins.md`](plugins.md): portable package, trust, isolated runtime, registry, and operator API behavior
- [`plugin-authoring-for-ai.md`](plugin-authoring-for-ai.md): prompt, Rust and TypeScript starters, and safe build-to-install workflow
- [`cli.md`](cli.md): native CLI setup, catalog, commands, JSON contract, and credentials
- [`mcp.md`](mcp.md): native MCP stdio server, scopes, resources, prompts, and lifecycle
- [`accessibility.md`](accessibility.md): accessibility contract for UI phases
- [`performance.md`](performance.md): memory/performance measurement rules
- [`setup.md`](setup.md): developer toolchain and commands
- [`engineering-practices.md`](engineering-practices.md): Google code-health practices as applied here

Architecture, frontend, backend, plugin, security, performance, setup, and release documents deepen in the phase that establishes each corresponding contract. Do not bulk-copy stale documentation from the archived implementation.
