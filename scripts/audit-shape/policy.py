"""Frozen discovery policy. Counts describe source, not linked machine code."""
from pathlib import PurePosixPath as P
import re

BASE = '78c6d1614525d5c13230d1bcec749b79f71ada15'
HISTORY_START = 'b19608248ac82334f470f114e44ccb2ed490234c'  # completed Phase 7
EVIDENCE = 'goals/rust-rewrite/evidence/codebase-audit'
EXCLUDED = ('goals/', 'dogfood-output/', 'scripts/audit-shape/')
JS = {'.ts', '.tsx', '.mjs', '.js', '.cjs', '.jsx'}
SOURCE = JS | {'.rs','.py','.sh','.c','.swift','.ps1','.html','.css','.wit','.sql'}


def generator(p):
    if p in {'src/ui/api/generated.ts', 'openapi/junban-v1.json'}:
        return 'scripts/contract.mjs: generate-openapi (utoipa DTOs) -> openapi-typescript'
    if p.endswith(('/private_body_types.rs', '/generated_body_adapters.rs')):
        return 'crates/junban-plugin-sdk/src/bin/junban-plugin-body-codegen.rs (canonical WIT)'
    if p.endswith('/bundled_registry_include.rs'):
        return 'junban-plugin-artifact registry include-table; scripts/check-phase7-plugin-artifacts.py'
    if '/generated/' in p and p.endswith('.rs'):
        return 'wit-bindgen rust from guest world; scripts/check-phase7-sdk-consumers.py'
    if '/generated/' in p and p.endswith('.d.ts'):
        return 'jco guest-types from guest world.wit and its WIT dependencies'
    if '/wit/deps/junban-plugin/' in p:
        return 'copy of crates/junban-plugin-sdk/wit/' + P(p).name
    return ''


def non_source_artifact(p):
    name = P(p).name
    if name == 'Cargo.lock': return 'Cargo resolver from package/workspace manifests'
    if name == 'pnpm-lock.yaml': return 'pnpm resolver from package.json, workspace and patches'
    if name == 'package-lock.json': return 'npm resolver from adjacent author/consumer package.json'
    if p.endswith('.wasm'): return 'compiled guest: corresponding source/world, build script or artifact-provenance in guest tree'
    if p.endswith(('.jbp','.jri')): return 'junban-plugin-artifact signed package/index; plugins/registry/registry-source.json'
    return ''


def source(p):
    return not p.startswith(EXCLUDED) and (P(p).suffix in SOURCE or p == 'openapi/junban-v1.json')


def category(p):
    path, name = P(p), P(p).name.lower()
    if generator(p): return 'generated'
    if (set(path.parts) & {'tests','test','__tests__','consumers','acceptance'} or
        re.search(r'(?:^|[._-])tests?(?:[._-]|$)|\.spec\.|fixture|opfs-mock', name) or
        '/phase6/' in p or '/phase7/' in p or p == 'src/ui/lib/phase6LocalVoiceAcceptance.ts' or
        any(part.startswith('tests_') for part in path.parts)):
        return 'test'
    if (p.startswith('scripts/') or name.endswith('.config.ts') or name in {'build.rs','build.mjs'} or
        'templates' in path.parts or name in {'generate-openapi.rs','junban-scale-seed.rs','scale_seed.rs','junban-plugin-body-codegen.rs'}):
        return 'tooling'
    return 'production'


# id, receiving slice, evidence path, anchor regex, decision to be tested.
HYPOTHESES = [
 ('app-port','A2','crates/junban-app/src/ports.rs',r'pub trait Repository:', 'Test breadth against narrow consumers and fake implementations; include supertraits, not just declared method count.'),
 ('app-service','A2','crates/junban-app/src/service.rs',r'pub struct JunbanService', 'Trace repeated forwarding edits between service, repository and tests; do not introduce a parallel trait.'),
 ('sqlite-forward','A2','crates/junban-storage/src/lib.rs',r'impl Repository for SqliteRepository', 'Trace one operation across forwarding, command construction and dispatch.'),
 ('sqlite-command','A2','crates/junban-storage/src/lib.rs',r'^enum Command', 'Compare command variants with forwarding and worker arms for duplicated change authority.'),
 ('sqlite-worker','A2','crates/junban-storage/src/lib.rs',r'^fn run_worker', 'Keep single connection, bounded queue, commit-before-publication and reply ordering.'),
 ('plugin-ops','A2','crates/junban-storage/src/plugin_ops.rs',r'^(?:pub\(super\) )?(?:mod |use )', 'Inspect root and children by behavior; invocation, lifecycle and resync already have owners.'),
 ('server-routes','A2','crates/junban-server/src/routes.rs',r'^(?:pub\(super\) )?(?:mod |use )', 'Compare child routes and shared transport/auth responsibilities; require a concrete edit cost.'),
 ('server-api-tests','A2','crates/junban-server/src/tests_api.rs',r'^(?:mod |use )', 'Compare root and children, including extracted recovery; name retained bug-catching test before removing an assertion.'),
 ('transfer-blank-line','A2','crates/junban-domain/src/transfer.rs',r'pub fn parse_markdown_transfer', 'RC R3 observed rejection of a blank separator. Accept it, retaining malformed-input validation and transfer coverage.'),
 ('task-detail','A3','src/ui/components/TaskDetailPanel.tsx',r'function TaskDetailPanel', 'Check competing draft/remote-refresh ownership; preserve dirty edits.'),
 ('layout','A3','src/ui/app/AppLayout.tsx',r'function AppLayout', 'Trace route/overlay ownership, QA-only imports and keyboard focus restoration.'),
 ('api-client','A3','src/ui/api/client.ts',r'function isEventStream', 'Compare HTTP/stream decode paths; preserve paging, cancellation, reconnect and authorization.'),
 ('timeblocking','A3','src/ui/views/Timeblocking.tsx',r'function Timeblocking', 'Compare view orchestration to scheduling/editor children; require more than span.'),
 ('functional-e2e','A3','tests/e2e/functional.spec.ts',r'\btest\(', 'Trace overlapping setup versus distinct product protections and coverage cost.'),
 ('short-window-nudge','A3','src/ui/hooks/useSmartNudges.ts',r'function useSmartNudges', 'R1 320x240: focused restore label partly covered; keep the toast and ensure focused control stays visible.'),
 ('plugin-glyph-colors','A3','src/ui/plugins/components/PluginBrowser.tsx',r'function PluginBrowser', 'R1 plugin glyph colors: replace ad-hoc colors with existing semantic tokens.'),
 ('dependency-deferrals','A4','package.json',r'"lucide-react"', 'Reassess lucide-react 1.79.0->1.80.0, Vitest 5.1.1->5.1.2, @types/node 26.6.7->26.6.11 and @types/react 19.3.1->19.3.3 with quarantine and visual checks.'),
 ('supply-chain','A4','Cargo.toml',r'^\[workspace.dependencies\]', 'Trace feature/duplicate/binary/license/advisory cost including separately locked guests and author tools.'),
 ('contributor-journey','A5','CONTRIBUTING.md',r'^#', 'Follow docs from clean Linux, macOS and Windows checkouts; distinguish unavailable observations.'),
 ('ci-friction','A5','.github/workflows/ci.yml',r'^name:', 'Compare actual timing, cache/retry data, diagnostics and artifact retention; preserve gates.'),
]
