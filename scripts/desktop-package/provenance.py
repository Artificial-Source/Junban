"""Create or independently recompute unsigned evidence on the native packaging runner.

Run after install.py, before changing the installed product. Inputs are the clean
workflow checkout, frozen Cargo cache, installed tools, bundle, fresh dist and the
trusted *private* install receipt. Neither command installs or runs the product.
Consistency with these inputs is not authentication of the builder or publisher.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import tomllib
import zlib
from pathlib import Path

from install import ROOT, TARGETS, artifact_in
from scan import ScanError, asset_manifest, binary_info, command, hash_file

REPO = 'Artificial-Source/Junban'
WORKFLOW = '.github/workflows/desktop.yml'
SBOM = 'sbom.spdx.json'
STATEMENT = 'provenance.unsigned.json'
CRATES = ('junban-desktop', 'junban-plugin-host')
VERSION = r'[0-9]+\.[0-9]+\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?'
OID = r'[0-9a-f]{40}'
NPM_NAME = r'(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*'


def require(condition, message):
    if not condition:
        raise ScanError(message)


def checked(pattern, value, label):
    require(isinstance(value, str) and re.fullmatch(pattern, value), f'invalid {label}')
    return value


def encode(value):
    return (json.dumps(value, indent=2, sort_keys=True, allow_nan=False) + '\n').encode('ascii')


def source_and_builder(root, workflow=WORKFLOW, job='package'):
    def git(*args):
        return command('git', *args, cwd=root)
    require(not git('status', '--porcelain=v1', '--untracked-files=normal'), 'source checkout is dirty')
    commit = checked(OID, git('rev-parse', 'HEAD'), 'source commit')
    tree = checked(OID, git('rev-parse', 'HEAD^{tree}'), 'source tree')
    env = os.environ
    require(commit == env['SOURCE_SHA'], 'checkout differs from requested package source')
    require(env['GITHUB_REPOSITORY'] == REPO and env['GITHUB_JOB'] == job
            and env['GITHUB_WORKFLOW_REF'].startswith(f'{REPO}/{workflow}@refs/'),
            'unexpected workflow identity')
    builder = {'repository': REPO, 'path': workflow, 'job': job,
               'workflowCommit': checked(OID, env['GITHUB_WORKFLOW_SHA'], 'workflow commit'),
               'runId': checked(r'[1-9][0-9]*', env['GITHUB_RUN_ID'], 'run ID'),
               'attempt': checked(r'[1-9][0-9]*', env['GITHUB_RUN_ATTEMPT'], 'attempt')}
    require(commit == builder['workflowCommit'] or
            git('rev-parse', f"{builder['workflowCommit']}:{workflow}") == git('rev-parse', f'HEAD:{workflow}'),
            'workflow material differs from the executed workflow')
    return {'commit': commit, 'tree': tree}, builder


def rust_toolchain(root, target):
    rust = dict(line.split(': ', 1) for line in command('rustc', '-vV', cwd=root).splitlines()[1:])
    require(rust['host'] == target, 'not the native target toolchain')
    cargo = command('cargo', '--version', cwd=root).split()
    return {'rustHost': target, 'rustc': checked(VERSION, rust['release'], 'rustc version'),
            'rustcCommit': checked(OID, rust['commit-hash'], 'rustc commit'),
            'llvm': checked(VERSION, rust['LLVM version'], 'LLVM version'),
            'cargo': checked(VERSION, cargo[1], 'cargo version')}


def toolchain(root, target):
    pnpm = shutil.which('pnpm')
    require(pnpm, 'pnpm missing')
    return {**rust_toolchain(root, target),
            'tauriCli': npm_version(root/'node_modules/@tauri-apps/cli', '@tauri-apps/cli'),
            'vite': npm_version(root/'node_modules/vite', 'vite'),
            'node': checked('v' + VERSION, command('node', '--version', cwd=root), 'Node version'),
            'pnpm': checked(VERSION, command(pnpm, '--version', cwd=root,
                            env={**os.environ, 'COREPACK_ENABLE_NETWORK': '0'}), 'pnpm version')}


def cargo_tree(root, target, crate):
    # prepare.mjs builds the sibling separately; Tauri release builds enable
    # custom-protocol on the shell only. Do not unify features across roots.
    features = ['--features', 'custom-protocol'] if crate == 'junban-desktop' else []
    return command('cargo', 'tree', '--frozen', '--target', target, '-p', crate, *features,
                   '--edges', 'normal,no-proc-macro', '--prefix', 'depth', '--format', '|{p}',
                   '--color', 'never', cwd=root)


class Inventory:
    def __init__(self):
        self.files = []
        self.packages = {}
        self.edges = set()

    def file(self, name, path, sha256):
        identifier = f'SPDXRef-File-{len(self.files) + 1}'
        # SPDX 2.3 requires SHA-1 for a File, in addition to our SHA-256.
        with path.open('rb') as stream:
            sha1 = hashlib.file_digest(stream, 'sha1').hexdigest()
        self.files.append({'SPDXID': identifier, 'fileName': './' + name,
                           'checksums': [{'algorithm': 'SHA1', 'checksumValue': sha1},
                                         {'algorithm': 'SHA256', 'checksumValue': sha256}],
                           'licenseConcluded': 'NOASSERTION', 'copyrightText': 'NOASSERTION'})
        return identifier

    def package(self, kind, name, version=None, **details):
        key = (kind, name, version)
        if key not in self.packages:
            item = {'SPDXID': f'SPDXRef-Package-{len(self.packages) + 1}', 'name': name,
                    'filesAnalyzed': False, 'downloadLocation': 'NOASSERTION',
                    'licenseConcluded': 'NOASSERTION', 'licenseDeclared': 'NOASSERTION',
                    'copyrightText': 'NOASSERTION', 'comment': kind, **details}
            if version is not None:
                item['versionInfo'] = version
            self.packages[key] = item
        return self.packages[key]['SPDXID']

    def relate(self, src, relation, dst):
        self.edges.add((src, relation, dst))

    def document(self, target, subject, created):
        self.relate('SPDXRef-DOCUMENT', 'DESCRIBES', subject)
        doc = {'SPDXID': 'SPDXRef-DOCUMENT', 'spdxVersion': 'SPDX-2.3', 'dataLicense': 'CC0-1.0',
               'name': f'Junban desktop {target}', 'creationInfo': {'created': created,
               'creators': ['Tool: junban-desktop-provenance-1']}, 'files': self.files,
               'comment': 'Logical payload names are relative to the binary or renderer root. Cargo edges are target normal dependencies, not proof of retained machine code. Web edges are emitted Vite assets, not lockfile package guesses.',
               'packages': list(self.packages.values()), 'relationships': [
                   {'spdxElementId': a, 'relationshipType': r, 'relatedSpdxElement': b}
                   for a, r, b in sorted(self.edges)]}
        doc['documentNamespace'] = f'https://github.com/{REPO}/spdx/' + hashlib.sha256(encode(doc)).hexdigest()
        return doc


def native_graph(inventory, tree, lock, crate, binary):
    parents = []
    require(tree, 'empty Cargo graph')
    for line in tree.splitlines():
        match = re.fullmatch(r'(\d+)\|([\w-]+) v(' + VERSION + r')(?: \(.*\))?', line, re.ASCII)
        require(match, 'unexpected cargo tree node')
        depth, name, version = match.groups()
        depth = int(depth)
        require(depth <= len(parents) and (depth or (not parents and name == crate)), 'invalid Cargo tree root/depth')
        entry = lock.get((name, version))
        require(entry is not None, 'target dependency missing from Cargo.lock')
        details = {}
        if 'source' in entry:
            require(entry['source'] == 'registry+https://github.com/rust-lang/crates.io-index', 'unknown Cargo source')
            details = {'downloadLocation': f'https://crates.io/api/v1/crates/{name}/{version}/download',
                       'checksums': [{'algorithm':'SHA256', 'checksumValue':
                                     checked(r'[a-f0-9]{64}', entry['checksum'], 'Cargo checksum')}]}
        node = inventory.package('Target Cargo normal dependency', name, version, **details)
        if depth:
            inventory.relate(parents[depth - 1], 'DEPENDS_ON', node)
        else:
            inventory.relate(binary, 'GENERATED_FROM', node)
        parents[depth:] = [node]


def npm_version(folder, name):
    package = json.loads((folder/'package.json').read_bytes())
    require(package['name'] == name, 'installed npm package identity mismatch')
    return checked(VERSION, package['version'], 'npm version')


def web_packages(inventory, root, archive, graph, ids):
    # Direct production inputs are not evidence that every package (or every
    # module within one) survived tree shaking. Only attribute an output file
    # to an npm package when Vite actually identifies its source.
    kind = 'Production renderer npm source (frozen installation)'
    modules = root/'node_modules'
    for name in sorted(json.loads((root/'package.json').read_bytes())['dependencies']):
        checked(NPM_NAME, name, 'direct npm dependency')
        node = inventory.package(kind, name, npm_version(modules/name, name))
        inventory.relate(node, 'BUILD_DEPENDENCY_OF', archive)
    for key, entry in sorted(graph.items()):
        src = entry.get('src', key)
        if not src.startswith('node_modules/'):
            continue
        match = re.match(r'node_modules/(?:(\.pnpm/[A-Za-z0-9@._=+-]+/node_modules)/)?(' + NPM_NAME + r')/', src)
        require(match, 'unknown Vite npm source layout')
        store, name = match.groups()
        node = inventory.package(kind, name, npm_version(modules/(store or '')/name, name))
        inventory.relate(ids[entry['file']], 'GENERATED_FROM', node)


def verify_web_encoding(path, identity, digest):
    # A gzip variant must be exactly one complete member encoding this sibling,
    # not an independently supplied script, truncated stream or concatenated file.
    decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
    sha = hashlib.sha256()
    remaining = identity.stat().st_size
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(16384), b''):
            try:
                data = decoder.decompress(chunk, remaining + 1)
            except zlib.error as error:
                raise ScanError('invalid compressed renderer asset') from error
            remaining -= len(data)
            require(remaining >= 0 and not decoder.unused_data, 'unexpected compressed renderer bytes')
            sha.update(data)
    require(decoder.eof and remaining == 0 and sha.hexdigest() == digest,
            'compressed renderer asset differs from identity')


def renderer_graph(inventory, root, archive, receipt):
    dist = root/'dist'
    assets = asset_manifest(dist)
    require(assets == receipt['assets_sha256'], 'fresh assets differ from packaged assets')
    ids = {}
    public = set(command('git', 'ls-files', '--', 'public/', cwd=root).splitlines())
    for name, digest in assets.items():
        encoded = re.fullmatch(r'(assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]+\.(?:js|css))\.gz', name)
        if encoded:
            identity = encoded[1]
            require(identity in ids, 'compressed renderer asset lacks identity')
            verify_web_encoding(dist/name, dist/identity, assets[identity])
        # Never serialize a Vite module ID (can contain an absolute build path).
        valid = (name in ('index.html', 'capture.html', '.vite/manifest.json')
                 or re.fullmatch(r'assets/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]+\.[A-Za-z0-9]+', name)
                 or encoded
                 or f'public/{name}' in public)
        require(valid, 'unexpected production asset name')
        ids[name] = inventory.file('dist/' + name, dist/name, digest)
        inventory.relate(archive, 'CONTAINS', ids[name])
        if encoded:
            inventory.relate(ids[name], 'GENERATED_FROM', ids[identity])
    graph = json.loads((dist/'.vite/manifest.json').read_bytes())
    roots = {key for key, entry in graph.items() if entry.get('isEntry')}
    web_packages(inventory, root, archive, graph, ids)
    require({'index.html', 'capture.html'} <= roots, 'missing production renderer entry')
    pending, seen = sorted(roots), set()
    while pending:
        key = pending.pop()
        if key in seen:
            continue
        seen.add(key)
        entry = graph[key]
        src = ids[entry['file']]
        if key in ('index.html', 'capture.html'):
            inventory.relate(ids[key], 'DEPENDS_ON', src)
        for name in [*entry.get('assets', []), *entry.get('css', [])]:
            inventory.relate(src, 'DEPENDS_ON', ids[name])
        for child in [*entry.get('imports', []), *entry.get('dynamicImports', [])]:
            require(child in graph, 'dangling renderer import')
            inventory.relate(src, 'DEPENDS_ON', ids[graph[child]['file']])
            pending.append(child)
    return assets


def documents(root, target, created):
    source, workflow = source_and_builder(root)
    tools = toolchain(root, target)
    materials = {name: hash_file(root/name) for name in
                 ('Cargo.lock', 'pnpm-lock.yaml', 'package.json', 'pnpm-workspace.yaml', 'rust-toolchain.toml', WORKFLOW)}
    lock = {(p['name'], p['version']): p for p in tomllib.loads((root/'Cargo.lock').read_text('utf-8'))['package']}
    receipt = json.loads((root/'target/desktop-evidence/package.json').read_bytes())
    require(receipt['commit'] == source['commit'] and receipt['target'] == target, 'install receipt source/target mismatch')
    _, kind, fmt = TARGETS[target]
    artifact = artifact_in(root/'target/release/bundle', kind)
    checked(r'(?i:Junban)_[0-9A-Za-z._+-]+\.(?:deb|dmg|exe)', artifact.name, 'native package name')
    digest = hash_file(artifact)
    pkg = receipt['package']
    require((artifact.name, digest, kind) == (pkg['name'], pkg['sha256'], pkg['format']), 'native package mismatch')
    inventory = Inventory()
    archive = inventory.file(artifact.name, artifact, digest)
    assets = renderer_graph(inventory, root, archive, receipt)
    installed = receipt['installed']
    paths = [Path(installed[key]) for key in ('main', 'host')]
    ext = '.exe' if fmt == 'PE' else ''
    require(paths[0].name.lower() in ('junban' + ext, 'junban-desktop' + ext)
            and paths[1].name == 'junban-plugin-host' + ext
            and set(receipt['binary_info']) == {p.name for p in paths}, 'unexpected installed binaries')
    binaries = {}
    packaged = {name.rsplit('!', 1)[-1].rsplit('/', 1)[-1].lower() for name in installed['scan']['native_files']}
    for crate, path in zip(CRATES, paths):
        info = binary_info(path)
        require(info and info['format'] == fmt and info['machines'] == [target.split('-')[0]], 'wrong installed machine')
        sha = hash_file(path)
        require({**info, 'sha256': sha} == receipt['binary_info'][path.name], 'installed binary differs from packaged binary')
        binaries[path.name] = sha
        binary = inventory.file(path.name, path, sha)
        inventory.relate(archive, 'CONTAINS', binary)
        native_graph(inventory, cargo_tree(root, target, crate), lock, crate, binary)
        for lib in sorted(set(info['imports'])):
            name = checked(r'[A-Za-z0-9_.+-]+', lib.rsplit('/', 1)[-1], 'imported library name')
            origin = 'Packaged dynamic library' if name.lower() in packaged else 'Host-provided dynamic library'
            inventory.relate(binary, 'DYNAMIC_LINK', inventory.package(origin, name))
        if crate == 'junban-desktop':
            runtime = {'ELF':'WebKitGTK', 'Mach-O':'WebKit', 'PE':'WebView2'}[fmt]
            versions = installed['webview'] if fmt == 'PE' else [installed['webview']]
            require(isinstance(versions, list) and versions, 'missing system webview')
            for version in sorted(set(versions)):
                checked(r'[0-9][0-9A-Za-z.:~+_-]*', version, 'system webview version')
                inventory.relate(binary, 'DEPENDS_ON', inventory.package('Host-provided webview', runtime, version))
    sbom = encode(inventory.document(target, archive, created))
    statement = {'_type': 'https://in-toto.io/Statement/v1',
                 'subject': [{'name': artifact.name, 'digest': {'sha256': digest}}],
                 'predicateType': f'https://github.com/{REPO}/desktop-package-provenance/v1',
                 'predicate': {'signingStatus': 'UNSIGNED', 'target': target, 'format': kind,
                               'source': source, 'workflow': workflow, 'materials': materials,
                               'toolchain': tools, 'binariesSha256': binaries, 'assetsSha256': assets,
                               'sbom': {'name': SBOM, 'sha256': hashlib.sha256(sbom).hexdigest()}}}
    return {SBOM: sbom, STATEMENT: encode(statement)}


def run(action, root, target):
    out = root/'target/desktop-evidence/provenance'
    if action == 'create':
        created = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        files = documents(root, target, created)
        out.mkdir(exist_ok=False)
        for name, data in files.items():
            (out/name).write_bytes(data)
    else:
        require(out.is_dir() and not out.is_symlink() and {p.name for p in out.iterdir()} == {SBOM, STATEMENT},
                'expected exactly the two public evidence files')
        require(all(p.is_file() and not p.is_symlink() for p in out.iterdir()), 'invalid public evidence file')
        created = json.loads((out/SBOM).read_bytes())['creationInfo']['created']
        checked(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z', created, 'SPDX creation time')
        dt.datetime.strptime(created, '%Y-%m-%dT%H:%M:%SZ')
        for name, data in documents(root, target, created).items():
            require((out/name).read_bytes() == data, f'{name} differs from independently collected materials')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['create', 'verify'])
    parser.add_argument('--target', choices=TARGETS, required=True)
    args = parser.parse_args()
    run(args.action, ROOT, args.target)
    print(f'{args.action}: {args.target} UNSIGNED evidence')
