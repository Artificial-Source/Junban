"""Public create/verify boundary with small inert payloads; no candidate is run."""
import gzip
import hashlib
import json
import os
import struct
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import provenance as p


TARGET = "x86_64-pc-windows-msvc"


def inert_pe(tag):
    # Minimal PE32+ import table, deliberately no executable sections.
    data = bytearray(512)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 60, 80)
    data[80:84] = b"PE\0\0"
    struct.pack_into("<HHIIIHHH", data, 84, 0x8664, 0, 0, 0, 0, 240, 0, 0x20B)
    struct.pack_into("<I", data, 104 + 60, len(data))
    struct.pack_into("<I", data, 104 + 108, 16)
    struct.pack_into("<II", data, 104 + 112 + 8, 352, 40)
    struct.pack_into("<I", data, 352 + 12, 416)
    data[416:429] = b"KERNEL32.dll\0"
    return data + tag


class OfflineEvidence(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        def put(name, data):
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            return path
        self.lock = put('Cargo.lock', b'[[package]]\nname="junban-desktop"\nversion="0.1.0"\n'
                        b'[[package]]\nname="junban-plugin-host"\nversion="0.1.0"\n'
                        b'[[package]]\nname="never-shipped"\nversion="2.0.0"\n')
        put('pnpm-lock.yaml', b'lockfileVersion: 9\n')
        put('pnpm-workspace.yaml', b'packages: ["."]\n')
        put('package.json', b'{"dependencies":{"react":"19.3.1"},"devDependencies":{"never-shipped":"1.0.0"}}')
        put('node_modules/react/package.json', b'{"name":"react","version":"19.3.1"}')
        put('node_modules/.pnpm/speech-codec@1.2.3/node_modules/speech-codec/package.json',
            b'{"name":"speech-codec","version":"1.2.3"}')
        put('rust-toolchain.toml', b'[toolchain]\nchannel="1.100.0"\n')
        put(p.WORKFLOW, b'name: Desktop packages\n')
        put('.gitignore', b'/target/\n/dist/\n/node_modules/\n')
        def git(*args):
            return subprocess.check_output(['git', '-C', str(self.root), *args], text=True).strip()
        git('init', '-q')
        git('add', '.')
        git('-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false',
            'commit', '-qm', 'fixture')
        self.sha = git('rev-parse', 'HEAD')
        self.tree = git('rev-parse', 'HEAD^{tree}')
        self.enterContext(patch.dict(os.environ, {'GITHUB_REPOSITORY': p.REPO,
            'SOURCE_SHA': self.sha, 'GITHUB_WORKFLOW_SHA': self.sha,
            'GITHUB_WORKFLOW_REF': f'{p.REPO}/{p.WORKFLOW}@refs/pull/1/merge',
            'GITHUB_RUN_ID': '123', 'GITHUB_RUN_ATTEMPT': '2', 'GITHUB_JOB': 'package'}))
        self.enterContext(patch.object(p, 'toolchain', return_value={'rustHost': TARGET}))
        self.enterContext(patch.object(p, 'cargo_tree', side_effect=lambda root, target, crate:
            f'0|{crate} v0.1.0 (/private/workspace/{crate})'))
        self.artifact = put('target/release/bundle/nsis/Junban_0.1.0_x64-setup.exe', b'inert installer')
        self.binaries = [put(f'target/install/{n}.exe', inert_pe(n.encode()))
                         for n in ('junban-desktop', 'junban-plugin-host')]
        manifest = {'capture.html': {'file':'assets/capture-123.js','isEntry':True},
                    'index.html': {'file':'assets/main-123.js','isEntry':True,'dynamicImports':['lazy']},
                    'lazy': {'file':'assets/lazy-456.js',
                             'src':'node_modules/.pnpm/speech-codec@1.2.3/node_modules/speech-codec/voice.js'}}
        put('dist/.vite/manifest.json', json.dumps(manifest).encode())
        for name in ('index.html', 'capture.html', *(v['file'] for v in manifest.values()), 'assets/worker-789.js'):
            put('dist/' + name, name.encode())
        put('dist/assets/main-123.js.gz', gzip.compress(b'assets/main-123.js', mtime=0))
        sha = lambda path: hashlib.sha256(path.read_bytes()).hexdigest()
        self.receipt = dict(commit=self.sha, target=TARGET, package=dict(name=self.artifact.name,
            format='nsis', sha256=sha(self.artifact), os_signature='do not publish this secret'),
            binary_info={f.name: dict(format='PE', machines=['x86_64'], imports=['KERNEL32.dll'], sha256=sha(f))
                         for f in self.binaries},
            assets_sha256={f.relative_to(self.root/'dist').as_posix():sha(f)
                           for f in (self.root/'dist').rglob('*') if f.is_file()},
            installed=dict(main=str(self.binaries[0]), host=str(self.binaries[1]),
                           webview=['130.0.1.2'], scan={'native_files':{}}))
        self.evidence = put('target/desktop-evidence/package.json', json.dumps(self.receipt).encode())
        self.out = self.evidence.parent/'provenance'

    def run_action(self, action):
        p.run(action, self.root, TARGET)

    def test_only_publishable_files_and_actual_dependency_edges(self):
        self.run_action('create')
        self.run_action('verify')
        self.assertEqual({f.name for f in self.out.iterdir()}, {'sbom.spdx.json','provenance.unsigned.json'})
        text = ''.join(f.read_text() for f in self.out.iterdir())
        for private in ('private/workspace', self.root.name, 'do not publish', 'never-shipped'):
            self.assertNotIn(private, text)
        sbom = json.loads((self.out/'sbom.spdx.json').read_text())
        files = {f['fileName']: f['SPDXID'] for f in sbom['files']}
        self.assertIn('./dist/assets/worker-789.js', files)  # copied/worker files need not have graph edges
        self.assertIn({'spdxElementId':files['./dist/assets/main-123.js'], 'relationshipType':'DEPENDS_ON',
                       'relatedSpdxElement':files['./dist/assets/lazy-456.js']}, sbom['relationships'])
        self.assertIn({'spdxElementId':files['./dist/assets/main-123.js.gz'], 'relationshipType':'GENERATED_FROM',
                       'relatedSpdxElement':files['./dist/assets/main-123.js']}, sbom['relationships'])
        packages = {p['name']: p for p in sbom['packages']}
        self.assertEqual(packages['KERNEL32.dll']['comment'], 'Host-provided dynamic library')
        self.assertEqual(packages['WebView2']['versionInfo'], '130.0.1.2')
        self.assertEqual(packages['react']['versionInfo'], '19.3.1')
        self.assertIn({'spdxElementId':files['./dist/assets/lazy-456.js'], 'relationshipType':'GENERATED_FROM',
                       'relatedSpdxElement':packages['speech-codec']['SPDXID']}, sbom['relationships'])
        stmt = json.loads((self.out/'provenance.unsigned.json').read_bytes())
        self.assertEqual(stmt['subject'][0]['digest']['sha256'], hashlib.sha256(b'inert installer').hexdigest())
        self.assertEqual(stmt['predicate']['source'], {'commit':self.sha,'tree':self.tree})
        self.assertEqual(stmt['predicate']['signingStatus'], 'UNSIGNED')

    def test_rejects_rehashed_but_wrong_or_trailing_encoded_payload(self):
        sidecar = self.root/'dist/assets/main-123.js.gz'
        data = sidecar.read_bytes()
        for variant in (gzip.compress(b'x' * len(b'assets/main-123.js')),
                        gzip.compress(b'x' * 65536), data[:-1], data + gzip.compress(b'')):
            with self.subTest(variant=variant):
                sidecar.write_bytes(variant)
                self.receipt['assets_sha256']['assets/main-123.js.gz'] = p.hash_file(sidecar)
                self.evidence.write_text(json.dumps(self.receipt))
                with self.assertRaises(p.ScanError):
                    self.run_action('create')

    def test_rejects_swapped_package_binary_or_asset_bytes(self):
        self.run_action('create')
        for path in [self.artifact, *self.binaries, self.root/'dist/assets/lazy-456.js']:
            with self.subTest(file=path.name):
                before = path.read_bytes()
                path.write_bytes(before + b'x')
                with self.assertRaises(ValueError):
                    self.run_action('verify')
                path.write_bytes(before)

    def test_rejects_merge_checkout_when_pull_request_head_was_requested(self):
        with patch.dict(os.environ, {'SOURCE_SHA': '1' * 40, 'GITHUB_SHA': self.sha}):
            with self.assertRaisesRegex(p.ScanError, 'requested package source'):
                self.run_action('create')
        self.assertFalse(self.out.exists())

    def test_rejects_receipt_from_another_source_or_target(self):
        for field, value in [('commit', '0'*40), ('target', 'aarch64-pc-windows-msvc')]:
            with self.subTest(field=field):
                self.evidence.write_text(json.dumps({**self.receipt, field:value}))
                with self.assertRaises(ValueError):
                    self.run_action('create')
        self.assertFalse(self.out.exists())

    def test_rejects_substituted_statement_materials_and_nonallowlisted_output(self):
        self.run_action('create')
        path = self.out/'provenance.unsigned.json'
        original = path.read_bytes()
        stmt = json.loads(original)
        for key, value in [('materials', {}), ('target', 'aarch64-pc-windows-msvc'), ('source', {}),
                           ('signingStatus','SIGNED'), ('privatePath','/home/example')]:
            with self.subTest(key=key):
                path.write_bytes(p.encode({**stmt, 'predicate':{**stmt['predicate'],key:value}}))
                with self.assertRaises(ValueError):
                    self.run_action('verify')
        path.write_bytes(original)
        (self.out/'private-key.txt').touch()
        with self.assertRaises(ValueError):
            self.run_action('verify')

    def test_rejects_consistently_rehashed_but_false_sbom(self):
        self.run_action('create')
        sbom = self.out/p.SBOM
        doc = json.loads(sbom.read_bytes())
        doc['files'][0]['checksums'][1]['checksumValue'] = '0' * 64
        sbom.write_bytes(p.encode(doc))
        path = self.out/p.STATEMENT
        stmt = json.loads(path.read_bytes())
        stmt['predicate']['sbom']['sha256'] = hashlib.sha256(sbom.read_bytes()).hexdigest()
        path.write_bytes(p.encode(stmt))
        with self.assertRaises(ValueError):
            self.run_action('verify')

    def test_rejects_changed_worktree_material(self):
        self.run_action('create')
        self.lock.write_text('# changed\n')
        with self.assertRaises(ValueError):
            self.run_action('verify')
