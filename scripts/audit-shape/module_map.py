"""Resolve Rust use-tree prefixes to tracked modules, not individual re-exported symbols."""
from collections import defaultdict
import rust


def rust_use_edges(data, crates, roots, files):
    children = defaultdict(list)
    for p, info in data.items():
        for name, custom, _, _, parents in info.get('modules', []):
            child = rust.resolve_module(p, name, custom, parents, files)
            children[p].append(((*filter(None, parents.split('/')), name), child))
    refs = {name.replace('-', '_'): next((t['path'] for t in c['targets'] if 'lib' in t['kind']), None) for name,c in crates.items()}
    entries = {t['path'] for c in crates.values() for t in c['targets']}
    entries.update(r+'/src/lib.rs' for r,_ in roots if r+'/src/lib.rs' in files)
    modules, locations = {}, defaultdict(list)
    def visit(entry, path, parts):
        key = (entry, parts)
        if key in modules: return
        modules[key] = path
        locations[path].append(key)
        for suffix, child in children[path]: visit(entry, child, parts+suffix)
    for p in sorted(entries): visit(p,p,())
    edges = set()
    for p,info in data.items():
        for line, inline, tokens in info.get('imports', []):
            for root, parts in locations[p]:
                base, rest = tokens[0], tokens[1:]
                if base in refs and refs[base]: entry, prefix = refs[base], ()
                elif base == 'crate': entry, prefix = root, ()
                else:
                    entry, prefix = root, parts + inline
                    if base == 'super': prefix = prefix[:-1]
                    elif base != 'self':
                        if (entry,prefix+(base,)) not in modules: continue
                        prefix += (base,)
                    while rest and rest[0]=='super': prefix, rest = prefix[:-1], rest[1:]
                path = prefix+rest
                while path and (entry,path) not in modules: path=path[:-1]
                target=modules.get((entry,path))
                if target and target!=p: edges.add((p,target,'use namespace',line))
    return edges
