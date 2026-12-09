#!/usr/bin/env python3
"""Generate immutable benchmark inputs through the release product's import and mutation APIs."""
import argparse
from datetime import date, timedelta
import hashlib
import importlib
import json
import os
from pathlib import Path
import random
import sys
import tempfile
import uuid

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
dogfood = importlib.import_module('run-phase7-plugin-dogfood')
# pending, completed, projects, tags (the board counts as one project)
SIZES = {'light': (200, 40, 10, 15), 'heavy': (5000, 20000, 80, 300),
         'extreme': (80000, 20000, 160, 300)}
VERBS = ('Review', 'Draft', 'Reconcile', 'Schedule', 'Verify', 'Publish')
SUBJECTS = ('handoff notes', 'budget forecast', 'meeting agenda', 'release checklist',
            'support coverage', 'migration guide', 'design feedback', 'inventory report')


from urllib.parse import urlencode


def owner(bindir, dist, profile, root):
    return dogfood.ProductServer(bindir / 'junban-server', bindir / 'junban-plugin-host',
                                 dist, profile, root, set(), 30, 120, 30, 'persona')


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def generate(name, args):
    pending, completed, projects, tags = SIZES[name]
    board_size = {'light': 20, 'heavy': 250, 'extreme': 800}[name]
    rng = random.Random(args.seed)
    inputs = hashlib.sha256()
    dest = args.output / name
    if dest.exists():
        raise FileExistsError(dest)
    with tempfile.TemporaryDirectory(dir=args.output, prefix=f'.{name}-') as tmp:
        root = Path(tmp)
        profile = root / 'live'
        server = owner(args.bin_dir, args.dist, profile, root)
        seq = 0

        def mutate(route, body, method='POST', status=200):
            nonlocal seq
            seq += 1
            key = uuid.uuid5(uuid.NAMESPACE_URL, f'junban-persona:{name}:{args.seed}:{seq}')
            return server.expect(method, '/api/v1' + route, status, body=body, operation_id=str(key))[0]

        try:
            server.start()
            board = mutate('/projects', {'name': 'Launch board', 'color': '#367BA8', 'view': 'board'},
                           status=201)['event']['snapshot']['project']['id']
            sections = [mutate('/sections', {'project_id': board, 'name': title}, status=201)
                        ['event']['snapshot']['section']['id'] for title in ('Planned', 'In progress')]
            # Fixed witnesses coexist with a populated board and weekly recurrence.
            for i, title in enumerate(('Prepare launch brief', 'Check launch dependencies', 'Weekly review')):
                body = {'title': title, 'due_date': str(args.as_of)}
                if i < 2:
                    body.update(project_id=board, section_id=sections[i])
                else:
                    body['recurrence_rule'] = 'weekly'
                task = mutate('/tasks', body, status=201)['event']['snapshot']['task']['id']
                if i == 2:
                    mutate(f'/tasks/{task}/reminders/reschedule', {'remind_at': f'{args.as_of + timedelta(days=14)}T09:00:00Z'})
                mutate(f'/tasks/{task}/comments', {'content': 'Reviewed with the project coordinator.'}, status=201)
            for i in range(2, board_size):
                mutate('/tasks', {'title': f'Review release item {i:04}', 'project_id': board,
                                  'section_id': sections[i % 2]}, status=201)
            for section in sections:
                ids = set()
                cursor = None
                while True:
                    params = {'project_id': board, 'section_id': section, 'limit': 100}
                    if cursor:
                        params['cursor'] = cursor
                    page, _ = server.expect('GET', '/api/v1/tasks?' + urlencode(params), 200)
                    ids.update(task['id'] for task in page['tasks'])
                    cursor = page.get('next_cursor')
                    if not cursor:
                        break
                if len(ids) != board_size // 2:
                    raise ValueError('Board section count mismatch')
            for history, count in ((False, pending - board_size - 1), (True, completed)):
                for first in range(0, count, 200):
                    rows = []
                    for i in range(first, min(first + 200, count)):
                        project = i % (projects - 1)
                        row = {'title': f'{rng.choice(VERBS)} {rng.choice(SUBJECTS)} · {"archive" if history else "work"} {i:06}',
                               'tags': [f'Topic {i % tags:03}'], 'priority': rng.randint(1, 4)}
                        if i % 7 or i < projects:
                            row['project'] = f'Initiative {project:03}'
                        if i < 70 or i % 5:
                            days = 0 if i < 70 else rng.randrange(-30, 61)
                            row['due_date'] = str(args.as_of + timedelta(days=days))
                        if i % 3 == 0:
                            row['description'] = 'Confirm the owner and record decisions before the next review.'
                            if i % 21 == 0:
                                # The product has Markdown notes, not a native attachment entity.
                                row['description'] += f'\nReference: [brief-{i}.pdf](https://example.invalid/brief-{i}.pdf) (PDF, 36 KB).'
                        rows.append(row)
                    content = json.dumps(rows, separators=(',', ':'))
                    inputs.update(content.encode())
                    body = {'format': 'json', 'content': content}
                    preview = mutate('/imports/preview', body)
                    if preview['warnings'] or len(preview['drafts']) != len(rows):
                        raise ValueError('Unexpected import preview')
                    receipt = mutate('/imports/apply', dict(body, fingerprint=preview['content_fingerprint']))
                    ids = receipt['event']['affected']['task_ids']
                    if len(set(ids)) != len(rows):
                        raise ValueError('Import count mismatch')
                    if history:
                        done = mutate('/tasks/actions', {'task_ids': ids, 'action': {'type': 'complete'}})
                        if set(done['event']['affected']['task_ids']) != set(ids):
                            raise ValueError('Completion count mismatch')
            if name != 'light':
                mutate('/plugins/community-policy', {'enabled': True}, method='PUT')
                pkg = next(entry for entry in dogfood.REGISTRY_AUTHORITY if entry[0] == 'pomodoro')
                installed = dogfood.install_registry(server, *pkg[:2], 'persona-pomodoro')
                dogfood.grant_exact(server, installed, 'persona-pomodoro')
                dogfood.enable(server, pkg[0], 'persona-pomodoro')
            catalog, _ = server.expect('GET', '/api/v1/catalog', 200)
            if (len(catalog['projects']), len(catalog['tags'])) != (projects, tags):
                raise ValueError('Catalog count mismatch')
        finally:
            server.stop()
        result = root / 'publish'
        result.mkdir(mode=0o700)
        clean = result / 'profile'
        clean.mkdir(mode=0o700)
        # Publish only durable workload data, not operator credentials or runtime identity.
        for path in (profile / 'junban.sqlite3', profile / 'plugins'):
            if path.exists():
                path.rename(clean / path.name)
        if (profile / 'junban.sqlite3-wal').exists():
            raise ValueError('Uncheckpointed owner WAL')
        manifest = {'persona': name, 'seed': args.seed, 'as_of': str(args.as_of), 'pending': pending,
                    'completed': completed, 'projects': projects, 'tags': tags, 'board_id': board,
                    'board_tasks': board_size,
                    'import_content_sha256': inputs.hexdigest(), 'server_sha256': digest(args.bin_dir / 'junban-server'),
                    'files': {str(p.relative_to(clean)): digest(p) for p in clean.rglob('*') if p.is_file()}}
        (result / 'manifest.json').write_text(json.dumps(manifest, indent=2) + '\n')
        result.rename(dest)
        print(f'Published {dest}', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--bin-dir', type=Path, required=True)
    parser.add_argument('--dist', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--seed', type=int, default=739)
    parser.add_argument('--as-of', type=date.fromisoformat, required=True)
    parser.add_argument('personas', nargs='+', choices=SIZES)
    args = parser.parse_args()
    os.umask(0o077)
    args.bin_dir, args.dist, args.output = (p.resolve() for p in (args.bin_dir, args.dist, args.output))
    args.output.mkdir(parents=True, exist_ok=True, mode=0o700)
    for name in args.personas:
        generate(name, args)
