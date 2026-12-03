"""History is an immutable input, not a moving 'last N commits' query."""
from collections import Counter
from itertools import combinations
from math import ceil
import subprocess
from policy import BASE, HISTORY_START, source, generator


def history():
    population = {p for p in subprocess.check_output(['git', 'ls-tree', '-r', '--name-only', BASE], text=True).splitlines() if source(p) and not generator(p)}
    cmd = ['git','log','--first-parent','--diff-merges=first-parent','--no-renames','--numstat','--format=@%H',HISTORY_START+'..'+BASE,'--']
    totals, touches, pairs = Counter(), Counter(), Counter()
    added, removed = Counter(), Counter()
    commits, changed = [], set()
    for line in subprocess.check_output(cmd, text=True).splitlines():
        if line.startswith('@'):
            pairs.update(combinations(sorted(changed), 2)); changed.clear()
            commits.append(line[1:])
        elif line:
            a, d, path = line.split('\t',2)
            if path in population:
                added[path] += int(a); removed[path] += int(d)
                totals[path] += int(a) + int(d); touches[path] += 1; changed.add(path)
    pairs.update(combinations(sorted(changed), 2))
    def cutoff(values):
        return sorted(values, reverse=True)[ceil(len(values)/10)-1] if values else None
    churn_cut = cutoff([totals[p] for p in population]); pair_cut = cutoff(list(pairs.values()))
    rows = [(p,added[p],removed[p],totals[p],touches[p],totals[p]>=churn_cut) for p in sorted(population)]
    top = [(a,b,n,touches[a],touches[b]) for (a,b),n in pairs.items() if n>=pair_cut]
    return (dict(command=cmd,first_parent_commits=commits,population=len(population),
                 observed_pairs=len(pairs),churn_cutoff=churn_cut,cochange_cutoff=pair_cut),
            rows,sorted(top,key=lambda p:(-p[2],p[:2])))
