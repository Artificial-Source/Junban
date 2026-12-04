#!/usr/bin/env python3
"""Reduce one complete journeys.py campaign without treating inner loops as independent samples."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
from statistics import median


def spread(xs):
    return f'{median(xs):.2f} [{min(xs):.2f}, {max(xs):.2f}]'


def summarize(root, *, persona_filter=None, surface_filter=None):
    env = json.loads((root/'environment.json').read_text())
    revisions = [b['revision'] for b in env['builds']]
    if len(revisions) != len(set(revisions)) or len(revisions) not in (1, 2):
        raise ValueError('Expected one baseline or two distinct revisions')
    count = env['args']['samples']
    if count < 5:
        raise ValueError('Fewer than five independent launches; not comparison evidence')
    seen = defaultdict(dict)
    for line in (root/'samples.jsonl').read_text().splitlines():
        row = json.loads(line)
        key = row['persona'], row['surface'], row['revision']
        if row['sample'] in seen[key]:
            raise ValueError('Duplicate launch identity')
        seen[key][row['sample']] = row
    print('| Persona | Surface | Metric | ' + ' | '.join(r[:10] for r in revisions)
          + (' | Paired change' if len(revisions)==2 else '') + ' |')
    print('|---' * (3+len(revisions)+int(len(revisions)==2)) + '|')
    personas = env['args']['persona']
    surfaces = env['args']['surface']
    for requested, available in ((persona_filter, personas), (surface_filter, surfaces)):
        if requested is not None and requested not in available:
            raise ValueError(f'{requested} was not requested by the collector')
    for persona in ([persona_filter] if persona_filter else personas):
        for surface in ([surface_filter] if surface_filter else surfaces):
            groups = [seen[persona,surface,rev] for rev in revisions]
            if any(set(group) != set(range(1,count+1)) for group in groups):
                raise ValueError(f'Incomplete {persona}/{surface}; refusing a partial table')
            samples = [s for g in groups for s in g.values()]
            for field in ('owner_day','profile_sha256'):
                if len({s[field] for s in samples}) != 1:
                    raise ValueError(f'Unmatched {field} in {persona}/{surface}')
            if len({json.dumps(s.get('identity'), sort_keys=True) for s in samples}) != 1:
                raise ValueError(f'Unmatched result rows in {persona}/{surface}')
            for s in samples:
                s['readings'] = {f'{k} (ms)':v for k,v in s['readings'].items()}
                for field in ('owner_pss_bytes','mcp_pss_bytes'):
                    if field in s:
                        s['readings'][field.replace('_bytes',' (MiB)')] = s[field] / 2**20
            metrics = sorted(samples[0]['readings'])
            if any(sorted(s['readings']) != metrics for s in samples):
                raise ValueError('Launches have incomparable metrics')
            for metric in metrics:
                values = [[g[i]['readings'][metric] for i in range(1,count+1)] for g in groups]
                cells = [persona,surface,metric,*(spread(xs) for xs in values)]
                if len(values)==2:
                    cells.append(spread([b-a for a,b in zip(*values, strict=True)]))
                print('| ' + ' | '.join(cells) + ' |')


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('campaign', type=Path)
    p.add_argument('--persona', help='report only this complete persona cohort')
    p.add_argument('--surface', help='report only this complete surface cohort')
    args = p.parse_args()
    summarize(args.campaign, persona_filter=args.persona, surface_filter=args.surface)
