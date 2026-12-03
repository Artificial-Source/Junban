"""Readable index over the machine-readable evidence, plus the comparison join."""
import csv
import json
from pathlib import Path
from collections import Counter


def render(out, manifest, crates, sites, gaps, table):
    entries = []
    notes = {
        'junban': ('CLI','One-shot HTTP automation client; may acquire a local API-only owner.'),
        'junban-mcp': ('MCP','Persistent stdio automation client; same authenticated CLI session/catalog.'),
        'junban-server': ('hosted','Tokio/Axum listener + static UI and shared HostedOwner.'),
        'junban-desktop': ('desktop','Native event loop, boot document, in-process owner; main and capture webviews use loopback HTTP.'),
        'junban-plugin-host': ('child','On-demand adjacent process; bounded Wasmtime execution, not in the owner.'),
        'junban-plugin-artifact': ('author CLI','Offline package/registry and signature tooling; not a resident service.'),
        'junban-plugin-body-codegen': ('generator','WIT-derived private Rust types and host adapters.'),
        'generate-openapi': ('generator','Utoipa API schema authority; scripts/contract.mjs also regenerates client types.'),
        'junban-scale-seed': ('measurement','Seed/measure SQLite workloads; not a user-facing runtime.'),
    }
    for owner,c in crates.items():
        for t in c['targets']:
            if 'bin' in t['kind']:
                kind,reason = notes.get(t['name'],('binary','Cargo binary target (see manifest).'))
                entries.append((kind,owner,t['path'],reason))
    web = {'index.html':'Hosted and desktop main document', 'capture.html':'Lazy Quick Capture document',
           'src-tauri/boot/index.html':'Embedded pre-listener Retry/Quit shell', 'tests/harness/index.html':'Separate QA harness, not the production build'}
    entries.extend(('document','web' if not p.startswith('src-tauri/') else 'junban-desktop',p,s) for p,s in web.items() if Path(p).is_file())
    for p in sorted(Path('src/ui/voice/local/workers').glob('*.worker.ts')):
        entries.append(('worker','browser voice',str(p),'Dedicated on-demand module worker via src/ui/voice/local/worker-host.ts'))
    for p in sorted(Path('plugins/reference').glob('*/src/*')):
        entries.append(('guest','reference plugin',str(p),'Guest component WIT exports; hosted in the plugin child, not Node.'))
    table('entrypoints','kind owner entry contract',entries)
    h=manifest['history']; probe=manifest['probe']; counts=manifest['triggers']; cat=manifest['loc']; rs=manifest['rust_loc']
    prod_sites=Counter(token for _,_,kind,token in sites if kind=='production'); docvis=Counter(vis for _,_,_,vis,_,_ in gaps)
    rows='\n'.join(f'| {k} | {cat[k]:,} | {rs[k]:,} |' for k in ('production','test','generated','tooling'))
    triggers=', '.join(f'{n:,} {k}' for k,n in sorted(counts.items()))
    content=f'''# Junban shape inventory · {out.name}

Revision `{manifest['revision']}`. This is discovery evidence, not a refactor scorecard.

| Physical LOC | All audited source | Rust only |
|---|---:|---:|
{rows}

**Findings:** {triggers}. Each has a stable key, evidence, decision and observation in [the ledger](../ledger/{out.name}.tsv). Assignments are questions unless supported by independent behavior evidence. A repeated edit is more informative than a large file.

**Feedback probe:** focused `junban-app` dev leaf compile {probe['compile_ns']/1e9:.3f} s; warm Cargo invocation of one exact service test {probe['test_ns']/1e9:.3f} s. [Manifest](manifest.json) contains commands, environment, cache protocol, toolchain and result. No full suite, clean, feature change or cache purge. This is local feedback latency, not release performance.

## Reading the inventory

`[]` in a module-neighbor column means no tracked local neighbors. A comparison row uses `-` for a value or evidence location absent from one phase.

- [Modules and ownership](modules.tsv): one row per tracked source, owner = responsibility (nearest workspace/guest crate, frontend area, test area or tooling), not author/blame. Forward and reverse local file neighbors include test, type-only, generated and conditional branches. [Edge witnesses](module-edges.tsv) distinguish Rust module declarations, use-tree namespaces and includes, static/re-export/dynamic JS imports, worker URLs and HTML entries. A namespace edge stops at the nearest declared module; it need not identify a symbol's ultimate re-export or prove execution. [Cargo map](crate-map.json) records target roots, declared features, internal dependency kinds/conditions and reverse dependents for every workspace crate, not just the timed package. [Top-level census](repository-areas.tsv) covers non-source areas too.
- [Runtime entries](entrypoints.tsv): the hosted server, native shell and CLI/MCP fallback share one profile owner (`crates/junban-server/src/hosted_owner.rs`, `owner_runtime.rs`). Desktop boot is not a second data path. Web `/` and `/capture.html` call the handwritten client over generated HTTP types. `vite.config.ts` separates the QA/test harness from the shipped entry. Voice engines load on demand in browser workers. Static import edges alone cannot prove what survives production tree-shaking.
- **Concurrency and interfaces:** `crates/junban-app/src/ports.rs` owns repository futures and application interfaces; `crates/junban-domain/src/lib.rs` owns business types. The exclusive profile lock and bounded `Command` queue in `crates/junban-storage/src/lib.rs` lead to one worker/SQLite connection. Publish after the transaction commits and before replying. `crates/junban-server/src/sse.rs` handles live/catch-up and disconnect; durable revisions, not broadcast delivery, are authoritative. `routes.rs` and DTOs own HTTP; the CLI catalog and MCP stdio adapt it rather than opening SQLite directly. AI/speech participants live under `ai_runtime.rs`/`speech_runtime.rs`; plugin callbacks and supervision in `plugin_runtime.rs` fence the optional Wasmtime child. SDK WIT defines the guest interface; the host's handwritten `bindings.rs` invokes compile-time bindgen (expanded untracked Rust has no LOC here). See `docs/architecture.md` for the runtime contract.
- **Other owners:** `scripts/` and root manifests/configs are contributor/build/verification tooling; `.github/` is CI/release automation. `plugins/` holds guests, author templates and signed registry inputs; `openapi/` is a derived contract, not another authority. `public/` supplies static assets. `tests/` owns cross-surface QA. `docs/`, `.agents/` and root guides serve users/contributors; `goals/` and `dogfood-output/` retain plans and historical evidence; `patches/` is third-party dependency patch material, not handwritten runtime source.
- **Shape rules:** count physical source lines including comments/blanks; extensions and categorical exclusions are explicit in `scripts/audit-shape/policy.py`. Whole tests, QA fixtures, and Rust `#[cfg(test)]` items/children are test LOC; build scripts, code generators and templates are separate tooling. Mixed frontend files stay with their owning source, not a guess at folded JS. Generated source and copied WIT are counted, never ranked as handwritten. Lockfiles and signed/compiled packages have exclusion ledger rows but no source LOC. Docs, historical snapshots, passive data/assets, third-party patches, ignored build products and the auditor itself are outside source LOC.
- [Function/test spans](functions.tsv) are inclusive source ranges. Rust measures a definition from its qualifiers through its matched closing brace; required trait declarations have no body. Strings (including raw), chars and comments (including nested block comments) are masked. Test = test attribute, not every helper in a test module. JS/TS uses the existing Prettier TypeScript AST (including callbacks and actual test registrations); Python uses `ast`. A test can meet both span thresholds. Other source types count for LOC; the plan's function/trait/site/doc audit is a Rust source inventory, not a compiled control-flow graph. Macros are not expanded.
- [Traits](traits.tsv) give direct required and default methods; supertraits are not silently rolled in. [Rust sites](rust-sites.tsv) distinguish unsafe tokens, lint allows, panic macros, unconditional/debug assertions, unwrap/expect and error variants by class. Production tokens: `{dict(sorted(prod_sites.items()))}`. Discovery sites are not proven reachable panics or unsoundness.
- [Rust doc candidates](rust-doc-gaps.tsv): syntactically visible named declarations/fields, re-exports, visible trait methods and crate roots lacking adjacent source rustdoc. `{dict(sorted(docvis.items()))}`. Visibility is declared, not semantically reachable; re-exports may inherit docs and macros/cfg may change the effective API. Inner crate docs are checked at lib/bin roots separately. These are review candidates, not a `missing_docs` lint count.
- [Churn](churn.tsv) = added + removed lines per RC-surviving handwritten source path, zeros included. [Co-change](cochange-hotspots.tsv) = number of integration commits touching both files, among all observed pairs. Window: completed Phase 7 `{manifest['history']['command'][-2].split('..')[0]}` (exclusive) through RC `{manifest['baseline']}` (inclusive); {len(h['first_parent_commits'])} first-parent diffs including merges against their first parent, no rename following. Frozen RC population: {h['population']} files, {h['observed_pairs']:,} observed pairs. Cutoffs (ceiling of 10% by descending rank, all ties included): {h['churn_cutoff']} changed lines and {h['cochange_cutoff']} joint commits. Moves, imports and bulk merges contribute; co-change is not causation. Do not slide the window for the after run.

**Scanner tools are not the product toolchain.** Install the locked frontend dependencies using the repository's Node {Path('.node-version').read_text().strip()} (`.node-version`) and pinned pnpm. For the A1 command only, select Python {manifest['python']} as `python3` and Node {manifest['node']} as `node` on `PATH`: these are the host versions used by the inventory and its Prettier parser. Both versions and the parser digest are frozen for the before/after comparison. This does not change the product build requirement or add a shipped Node runtime.

Rerun from the clean audit checkout with its locked pnpm dependencies available: `python3 scripts/audit-shape/scan.py after`. Set `JUNBAN_AUDIT_HEAVY` to the executable single-job, memory-capped wrapper and `JUNBAN_AUDIT_SCRATCH` to a writable private directory outside the checkout. Defaults are `bin/junban-heavy` and `AuditA1` under `${{XDG_CACHE_HOME:-$HOME/.cache}}/junban-overnight`. The scanner acquires exactly one reservation; there is no unwrapped fallback. The raw receipt with local paths stays in scratch. The manifest identifies the wrapper by digest and the target by its fresh-directory protocol. The after comparison still requires the same host/toolchain, wrapper digest, feature sets, cache protocol and exact passing test.
'''
    (out/'README.md').write_text(content)


def compare(out, manifest):
    ledger=out.parent/'ledger'
    def load(phase):
        with (ledger/(phase+'.tsv')).open() as f: return {r['id']:r for r in csv.DictReader(f,delimiter='\t')}
    lhs,rhs=load('before'),load('after')
    with (ledger/'comparison.tsv').open('w',newline='') as f:
        w=csv.writer(f,delimiter='\t',lineterminator='\n'); w.writerow(['id','trigger','subject','observation','before_value','after_value','before_evidence','after_evidence'])
        for key in sorted(lhs.keys()|rhs.keys()):
            a,b=lhs.get(key,{}),rhs.get(key,{})
            item=a or b
            w.writerow([key,item['trigger'],item['subject'],'still observed' if a and b else 'new' if b else 'not observed (check moves/renames)',a.get('value','-'),b.get('value','-'),a.get('evidence','-'),b.get('evidence','-')])
    old=json.loads((out.parent/'before/manifest.json').read_text())
    (out/'delta.json').write_text(json.dumps({
        'before':old['revision'],'after':manifest['revision'],
        'loc_delta':{k:manifest['loc'][k]-v for k,v in old['loc'].items()},
        'rust_loc_delta':{k:manifest['rust_loc'][k]-v for k,v in old['rust_loc'].items()},
        'timing_delta_seconds':{k:(manifest['probe'][k]-old['probe'][k])/1e9 for k in ('compile_ns','test_ns')},
    },indent=2)+'\n')
