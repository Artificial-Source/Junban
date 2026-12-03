#!/usr/bin/env python3
"""Inventory a clean Junban checkout. Results go outside the checkout; timing is opt-in."""
import argparse
import ast
from collections import Counter, defaultdict
import csv
import hashlib
import json
import os
from pathlib import Path
import platform
import posixpath
import re
import subprocess
import sys

sys.dont_write_bytecode = True
import history
import module_map
import policy as P
import probe as cargo_probe
import report
import rust

HERE = Path(__file__).resolve().parent

def cmd(*args):
    return subprocess.check_output(args, text=True).strip()

def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def tsv(path, columns, rows):
    with path.open('w', newline='', encoding='utf-8') as f:
        w = csv.writer(f, delimiter='\t', lineterminator='\n')
        w.writerow(columns.split()); w.writerows(rows)

def dump(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + '\n')

def clean_inputs():
    if Path.cwd() != Path(cmd('git','rev-parse','--show-toplevel')):
        sys.exit('Select the root of a clean Git checkout with --source')
    scope = ['--','.',':(exclude)scripts/audit-shape/**',':(exclude)'+P.EVIDENCE+'/**']
    subprocess.run(['git','diff','--quiet','HEAD',*scope], check=True)
    if cmd('git','ls-files','--others','--exclude-standard',*scope):
        sys.exit('Untracked product inputs: use a clean audit worktree')

def timing(phase, scratch, wrapper):
    (scratch/'tmp').mkdir(parents=True, exist_ok=True)
    dest = scratch/(phase+'-probe.json')
    settings = dict(TMPDIR=str(scratch/'tmp'), CARGO_BUILD_JOBS='6', RUST_TEST_THREADS='4',
                    CARGO_PROFILE_DEV_DEBUG='0', CARGO_PROFILE_TEST_DEBUG='0', CARGO_INCREMENTAL='0', RUSTC_WRAPPER='', RUSTFLAGS='')
    env = os.environ | settings
    if wrapper: env['JUNBAN_HEAVY_MEM']='6G'
    else: env.pop('JUNBAN_HEAVY_MEM', None)
    for key in ('CARGO_ENCODED_RUSTFLAGS','RUSTC_WORKSPACE_WRAPPER'):
        env.pop(key, None)
    subprocess.run([*wrapper, sys.executable, HERE/'probe.py', dest], env=env, check=True)
    return json.loads(dest.read_text())

def parser_install():
    # A clean linked worktree may share the primary worktree's frozen install.
    primary = cmd('git','worktree','list','--porcelain').splitlines()[0].removeprefix('worktree ')
    base = next((p for p in (Path.cwd(), HERE.parent.parent, Path(primary)) if (p/'node_modules/prettier').exists()), None)
    if not base: sys.exit('Install the locked pnpm dependencies first (Prettier parser required).')
    return base

def locate(path, reference, files):
    if not reference.startswith(('.', '/')): return None
    p = posixpath.normpath(posixpath.join(posixpath.dirname(path),reference.split('?')[0])).lstrip('/')
    return next((v for v in [p, *(p+s for s in ('.ts','.tsx','.js','.mjs','.jsx')), *(p+'/index'+s for s in ('.ts','.tsx','.js'))] if v in files),None)

def owner(path, roots):
    for root, name in roots:
        if path.startswith(root+'/'): return name
    if path.startswith('src/ui/'): return 'web/'+path.split('/')[2]
    if path.startswith('plugins/'): return '/'.join(path.split('/')[:3])
    if path.startswith('tests/'): return '/'.join(path.split('/')[:2])
    if path.startswith(('src/','index.html','capture.html')): return 'web/entry'
    if path.startswith('openapi/'): return 'junban-server'
    return 'contributor tooling'

def collect(phase, output, start, end, wrapper, timed):
    head = cmd('git','rev-parse','HEAD')
    probe = timing(phase, output/'probe', wrapper) if timed else None
    if probe and probe['head'] != head: sys.exit('Timing receipt does not match checked out HEAD')
    tracked = cmd('git','ls-tree','-r','--name-only',head).splitlines()
    files = sorted(filter(P.source, tracked))
    file_set = set(files)
    categories = {p:P.category(p) for p in files}
    install = parser_install()
    js_paths = [p for p in files if Path(p).suffix in P.JS and not P.generator(p)]
    js = json.loads(subprocess.check_output(['node', HERE/'frontend.cjs', install], input=json.dumps(js_paths), text=True))
    jsfiles = js.pop('files')
    crates = probe.pop('crates') if probe else cargo_probe.crate_map(wrapper)
    if probe:
        feature_sets = defaultdict(set)
        for fp in (Path(probe['target'])/'debug/build').glob('junban-*/*/fingerprint/*lib-*.json'):
            feature_sets[fp.parents[2].name].add(tuple(json.loads(json.loads(fp.read_text())['features'])))
        if 'junban-app' not in feature_sets: raise ValueError('missing focused-build Cargo feature fingerprints')
        probe['workspace_feature_sets'] = {k:sorted(map(list,v)) for k,v in feature_sets.items()}
        probe['target'] = 'fresh private target'
    roots = sorted([(c['root'], n) for n,c in crates.items()] + [(p[:-11], p[:-11]) for p in tracked if p.endswith('/Cargo.toml') and p[:-11] not in {c['root'] for c in crates.values()}], key=lambda t:-len(t[0]))
    targets = {t['path'] for c in crates.values() for t in c['targets'] if set(t['kind']) & {'bin','lib','proc-macro','cdylib'}}
    # Include separately locked guest library roots, not integration tests.
    targets.update(root+'/src/lib.rs' for root,_ in roots if root+'/src/lib.rs' in file_set)
    out = output/phase; ledger_dir = output/'ledger'; out.mkdir(parents=True, exist_ok=True); ledger_dir.mkdir(exist_ok=True)
    def table(name, columns, rows): tsv(out/(name+'.tsv'),columns,rows)
    ledger, counts = [], Counter()
    def finding(kind, identity, evidence, metric, decision, result):
        # Stable across line moves and score changes. Natural keys are retained in the row.
        ident = hashlib.sha256((kind+'\0'+identity).encode()).hexdigest()[:16]
        ledger.append((kind+'-'+ident,kind,identity,evidence,metric,decision,result)); counts[kind]+=1
    data, nlines, edges = {}, {}, []
    for p in files:
        text = Path(p).read_text(); nlines[p] = len(text.splitlines())
        if P.generator(p): continue
        if p.endswith('.rs'):
            info = rust.inspect(p,text); data[p]=info
            for name,custom,test,line,parents in info['modules']:
                dest = rust.resolve_module(p,name,custom,parents,file_set)
                if dest is None: raise ValueError(f'unresolved Rust mod: {p}:{line}: {name}')
                edges.append((p,dest,'cfg(test) mod' if test else 'mod',line))
            for m in re.finditer(r'\binclude!\(\s*"([^"]+)"\s*\)',text):
                dest = locate(p,m[1],file_set)
                if dest: edges.append((p,dest,'include!',text.count('\n',0,m.start())+1))
        elif p in jsfiles:
            data[p] = jsfiles[p]
            for kind,ref,line in data[p]['imports']:
                if dest := locate(p,ref,file_set): edges.append((p,dest,kind,line))
        elif p.endswith('.py'):
            funcs=[]
            def walk(node, prefix=''):
                if isinstance(node, (ast.ClassDef,ast.FunctionDef,ast.AsyncFunctionDef)):
                    prefix += ('::' if prefix else '')+node.name
                    if not isinstance(node,ast.ClassDef): funcs.append((node.lineno,node.end_lineno,prefix,node.name.startswith('test_')))
                for child in ast.iter_child_nodes(node): walk(child,prefix)
            walk(ast.parse(text,filename=p)); data[p]={'functions':funcs}
        elif p.endswith('.html'):
            for m in re.finditer(r'<script\b[^>]*?\bsrc="([^"]+)"',text):
                dest=locate(p,m[1] if m[1].startswith(('.', '/')) else './'+m[1],file_set)
                if dest: edges.append((p,dest,'script',text.count('\n',0,m.start())+1))

    while True:
        old = categories.copy()
        for a,b,kind,_ in edges:
            if b.endswith('.rs') and categories[b]=='production' and (kind=='cfg(test) mod' or (kind=='mod' and categories[a]=='test')): categories[b]='test'
        if old==categories: break
    edges.extend(module_map.rust_use_edges(data, crates, roots, file_set))
    all_funcs, all_traits, sites, gaps, inventory = [], [], [], [], []
    totals, rs_totals = Counter(), Counter()
    deps, rev = defaultdict(set), defaultdict(set)
    for a,b,_,_ in edges: deps[a].add(b); rev[b].add(a)
    for p in files:
        info = data.get(p,{}); cat = categories[p]; n = nlines[p]
        testlines = set()
        for a,b in info.get('test_regions',[]): testlines.update(range(a,b+1))
        def class_at(line): return 'test' if line in testlines else cat
        loc = Counter({cat:n})
        if cat != 'test': loc[cat]-=len(testlines); loc['test']+=len(testlines)
        if min(loc.values())<0 or sum(loc.values())!=n: raise ValueError('invalid LOC partition: '+p)
        totals.update(loc)
        if p.endswith('.rs'): rs_totals.update(loc)
        inventory.append((p,owner(p,roots),cat,n,*(loc[x] for x in ('production','test','generated','tooling')),','.join(sorted(deps[p])) or '[]',','.join(sorted(rev[p])) or '[]'))
        if loc['production']>=2000:
            finding('file',p,p,loc['production'],'Inspect change authority before splitting','production physical LOC >= 2000')
        for a,b,name,test in info.get('functions',[]):
            span=b-a+1; anchor=f'{p}:{a}-{b}'; ident=p+'::'+name
            all_funcs.append((p,a,b,span,class_at(a),'test' if test else 'function',name))
            if span>=200: finding('function',ident,anchor,span,'Trace responsibility and edit/test cost; no size-only split','inclusive span >= 200')
            if test and span>=250: finding('test',ident,anchor,span,'Preserve distinct consumer-visible failures; compare retained tests','test span >= 250')
        for line,name,required,default,vis in info.get('traits',[]):
            all_traits.append((p,line,name,required,default,vis or 'private',class_at(line)))
            if required>=40: finding('trait',p+'::'+name,f'{p}:{line}',required,'Trace narrow consumers and fake implementation burden','direct required methods >= 40; defaults and supertraits excluded')
        sites.extend((p,line,class_at(line),token) for line,token in info.get('sites',[]))
        gaps.extend((p,line,class_at(line),vis,kind,name) for line,vis,kind,name in info.get('docs',[]))
        if p in targets and not info.get('crate_doc',False): gaps.append((p,1,cat,'crate-root','crate',owner(p,roots)))
    for p in tracked:
        if p.startswith(P.EXCLUDED): continue
        gen=P.generator(p) or P.non_source_artifact(p)
        if gen: finding('generated',p,p,nlines.get(p,'non-source'),'Edit/regenerate at authority: '+gen,'excluded from handwritten thresholds')
    hist,churn,cochange = history.history(start, end)
    for p,_,_,score,touches,hot in churn:
        if hot: finding('churn',p,end[:10]+':'+p,score,'Read integration diffs; churn is not a defect',f'{touches} first-parent changes')
    for a,b,n,ta,tb in cochange:
        finding('cochange',a+' + '+b,end[:10]+':'+a+' + '+b,n,'Trace a shared edit; large landing commits can couple unrelated files',f'{n} joint changes of {ta} / {tb}')
    for key,who,p,regex,reason in P.HYPOTHESES:
        match = next((i for i,s in enumerate(Path(p).read_text().splitlines(),1) if re.search(regex,s)),None) if Path(p).is_file() else None
        finding('hypothesis',key,f'{p}:{match}' if match else p,who,reason,'anchor present; assigned for assessment' if match else 'original anchor absent; trace replacement against baseline')

    manifest=dict(revision=head,tree=cmd('git','rev-parse','HEAD^{tree}'),baseline=end,history=hist,
        wrapper_sha256=sha(wrapper[0]) if wrapper else None,
        python=platform.python_version(),node=cmd('node','--version'),git=cmd('git','--version'),frontend_parser=js,
        scanner={p.name:sha(p) for p in sorted(HERE.iterdir()) if p.suffix in {'.py','.cjs'}},
        probe=probe,source_files=len(files),loc=totals,rust_loc=rs_totals,triggers=counts)
    compare = phase=='after' and (output/'before/manifest.json').exists()
    if compare:
        before=json.loads((output/'before/manifest.json').read_text())
        fixed=['history','scanner','frontend_parser','baseline','python','node','git']
        diff=[k for k in fixed if manifest[k]!=before[k]]
        if probe and before['probe']:
            diff += ['probe.'+k for k in ('platform','cpu','rustc','cargo','env','commands','metadata','workspace_feature_sets') if probe[k]!=before['probe'][k]]
            if manifest['wrapper_sha256']!=before['wrapper_sha256']: diff.append('wrapper')
        if diff: sys.exit('incomparable inputs: '+', '.join(diff))
    table('modules','path owner category physical production test generated tooling direct_modules reverse_modules',inventory)
    table('module-edges','from to kind line',sorted(edges))
    table('functions','path start end span category kind name',all_funcs)
    table('traits','path line name required default visibility category',all_traits)
    table('rust-sites','path line category token',sites)
    table('rust-doc-gaps','path line category visibility kind name',gaps)
    table('churn','path added deleted churn commits top_decile',churn)
    table('cochange-hotspots','left right joint_commits left_commits right_commits',cochange)
    tsv(ledger_dir/(phase+'.tsv'),'id trigger subject evidence value decision result',sorted(ledger,key=lambda r:(r[1],r[2])))
    dump(out/'crate-map.json',crates)
    by_area=Counter(p.split('/')[0] if '/' in p else '(root)' for p in tracked if not p.startswith((P.EVIDENCE+'/', 'scripts/audit-shape/')))
    table('repository-areas','area tracked_files scanned_sources',[(a,n,sum(p.startswith(a+'/') if a!='(root)' else '/' not in p for p in files)) for a,n in sorted(by_area.items())])
    dump(out/'manifest.json',manifest)
    report.render(out,manifest,crates,sites,gaps,table)
    if compare: report.compare(out,manifest)
    subprocess.run([install/'node_modules/.bin/prettier','--write',*sorted(out.glob('*.json')),out/'README.md'],check=True)
    print(json.dumps({k:manifest[k] for k in ('revision','loc','rust_loc','triggers')},indent=2))


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('phase',choices=['before','after'])
    parser.add_argument('--output',type=Path,required=True,help='Scratch output directory outside the source checkout')
    parser.add_argument('--source',type=Path,default=Path.cwd(),help='Clean checkout to measure (default: current directory)')
    parser.add_argument('--history',required=True,metavar='START..END',help='Fixed first-parent churn window; END defines the path cohort')
    parser.add_argument('--timings',action='store_true',help='Also build and run the focused Rust test (default: metadata only)')
    parser.add_argument('--wrapper',type=Path,help='Optional executable to wrap Cargo metadata or the complete timing probe')
    args=parser.parse_args()
    output=args.output.resolve()
    wrapper=[args.wrapper.expanduser().resolve()] if args.wrapper else []
    os.chdir(args.source)
    clean_inputs()
    if output.is_relative_to(Path.cwd()): parser.error('use an output directory outside the source checkout')
    endpoints=args.history.split('..')
    if len(endpoints)!=2 or not all(endpoints): parser.error('history must be START..END')
    start,end=(cmd('git','rev-parse','--verify',ref+'^{commit}') for ref in endpoints)
    collect(args.phase,output,start,end,wrapper,args.timings)

if __name__=='__main__': main()
