"""Join only native-QA observations from the same target AND installer. Package CI is separate."""
import argparse
import json
from pathlib import Path

TARGETS = ['x86_64-unknown-linux-gnu', 'x86_64-apple-darwin', 'aarch64-apple-darwin',
           'x86_64-pc-windows-msvc', 'aarch64-pc-windows-msvc']
COMMON = {'workspace', 'close_restore', 'quit', 'os_registration', 'hidden_login_launch', 'actual_os_login',
          'capture', 'backup_download', 'picker_restore_restart', 'no_replace_export', 'mic_consent',
          'reminder_banner', 'visual_comparison', 'accessibility', 'warning', 'no_host_at_checkpoint'}
LINUX = {'desktop_pss', 'wayland_fallback', 'gnome_banner_lifetime'}


def matrix(inputs):
    targets = {t: {} for t in TARGETS}
    for target, filename, doc in inputs:
        artifact = doc.get('artifact', {})
        sha = artifact.get('deb_sha256', doc.get('artifact_sha256'))
        if not sha:
            raise ValueError(f'{filename}: unbound evidence')
        rev = artifact.get('revision', doc.get('revision'))
        group = targets[target].setdefault(sha, dict(artifact_sha256=sha, revision=rev, real={}, stand_in={}, sources=[]))
        if group['revision'] != rev:
            raise ValueError(f'{sha}: conflicting source revisions')
        group['sources'].append(dict(file=filename, verdict=doc.get('verdict', doc.get('classification'))))
        for case, entry in doc.get('observations', {}).items():
            quality = entry['classification'].replace('-', '_')
            if quality not in ('real', 'stand_in'):
                continue
            group[quality]['workspace' if case == 'main' else case] = dict(source=filename)
        if doc.get('classification') == 'real' and doc.get('probe') == 'task control in installed workspace via OS accessibility':
            group['real']['workspace'] = dict(source=filename)
        if doc.get('mode') == 'measure' and doc.get('verdict') in ('passed', 'over-budget') and doc.get('summary'):
            real_seat = doc.get('environment', {}).get('display_class') == 'real Wayland/GPU seat'
            key = 'desktop_pss' if real_seat else 'x11_diagnostic_pss'
            group['real' if real_seat else 'stand_in'][key] = dict(source=filename, result=doc['verdict'])
    for target, artifacts in list(targets.items()):
        rows = list(artifacts.values()) or [dict(artifact_sha256=None, revision=None, real={}, stand_in={}, sources=[])]
        for row in rows:
            expected = COMMON | (LINUX if target == TARGETS[0] else set())
            row['absent'] = sorted(expected.difference(row['real'], row['stand_in']))
        targets[target] = rows
    return dict(schema=1, scope='installed native QA only; package/update/handshake and independent headless budget are separate',
                semantics='real = installed native observation (Xvfb can host the app); stand_in = specifically simulated OS action; absent = no bound witness in these inputs, not an exemption', targets=targets)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--record', action='append', default=[], metavar='TARGET=REPORT.json')
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    inputs = []
    for arg in args.record:
        target, filename = arg.split('=', 1)
        p = Path(filename)
        inputs.append((target, p.name, json.loads(p.read_text())))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(matrix(inputs), indent=2) + '\n')
