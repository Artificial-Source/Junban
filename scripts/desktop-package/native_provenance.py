"""Create or independently recompute unsigned evidence for an installed native desktop package.

Run after native_package.py installs the package, before anything changes it. Like
provenance.py, consistency with these inputs does not authenticate the builder or publisher.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import tomllib
from pathlib import Path

from install import ROOT, TARGETS
from native_package import CRATE, INSTALLER, one
from provenance import (REPO, SBOM, STATEMENT, VERSION, Inventory, cargo_tree, checked, encode, native_graph,
                        require, rust_toolchain, source_and_builder)
from scan import binary_info, command, hash_file

WORKFLOW = '.github/workflows/native-packages.yml'
CRATE_NAME = 'junban-native'


def documents(root, target, bundle, receipt, created):
    source, workflow = source_and_builder(root, WORKFLOW, 'package')
    tools = {**rust_toolchain(root, target),
             'cargoPackager': checked(VERSION, command('cargo-packager', '--version').split()[-1], 'cargo-packager')}
    materials = {name: hash_file(root/name) for name in
                 ('Cargo.lock', 'rust-toolchain.toml', WORKFLOW, (CRATE/'packaging.json').relative_to(root).as_posix())}
    lock = {(p['name'], p['version']): p for p in tomllib.loads((root/'Cargo.lock').read_text('utf-8'))['package']}
    _, kind, fmt = TARGETS[target]
    artifact = one(bundle.glob(INSTALLER[kind]), f'{kind} installer')
    digest = hash_file(artifact)
    package = receipt['package']
    require((receipt['commit'], receipt['target']) == (source['commit'], target), 'install receipt source/target mismatch')
    require((artifact.name, digest, kind) == (package['name'], package['sha256'], package['format']),
            'native package mismatch')
    inventory = Inventory()
    archive = inventory.file(artifact.name, artifact, digest)
    main = Path(receipt['installed']['main'])
    info = binary_info(main)
    sha = hash_file(main)
    require(info and info['format'] == fmt and info['machines'] == [target.split('-')[0]], 'wrong installed machine')
    require({**info, 'sha256': sha} == receipt['binary_info'][main.name], 'installed binary differs from packaged binary')
    binary = inventory.file(main.name, main, sha)
    inventory.relate(archive, 'CONTAINS', binary)
    native_graph(inventory, cargo_tree(root, target, CRATE_NAME), lock, CRATE_NAME, binary)
    packaged = {name.rsplit('!', 1)[-1].rsplit('/', 1)[-1].lower() for name in receipt['expanded']['native_files']}
    for lib in sorted(set(info['imports'])):
        name = checked(r'[A-Za-z0-9_.+-]+', lib.rsplit('/', 1)[-1], 'imported library name')
        origin = 'Packaged dynamic library' if name.lower() in packaged else 'Host-provided dynamic library'
        inventory.relate(binary, 'DYNAMIC_LINK', inventory.package(origin, name))
    sbom = encode(inventory.document(target, archive, created))
    statement = {'_type': 'https://in-toto.io/Statement/v1',
                 'subject': [{'name': artifact.name, 'digest': {'sha256': digest}}],
                 'predicateType': f'https://github.com/{REPO}/native-package-provenance/v1',
                 'predicate': {'signingStatus': 'UNSIGNED', 'target': target, 'format': kind,
                               'source': source, 'workflow': workflow, 'materials': materials,
                               'toolchain': tools, 'binariesSha256': {main.name: sha},
                               'sbom': {'name': SBOM, 'sha256': hashlib.sha256(sbom).hexdigest()}}}
    return {SBOM: sbom, STATEMENT: encode(statement)}


def run(action, target, bundle, receipt_path, out):
    receipt = json.loads(receipt_path.read_bytes())
    if action == 'create':
        created = dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
        files = documents(ROOT, target, bundle, receipt, created)
        out.mkdir(exist_ok=False)
        for name, data in files.items():
            (out/name).write_bytes(data)
        return
    require(out.is_dir() and not out.is_symlink() and {p.name for p in out.iterdir()} == {SBOM, STATEMENT},
            'expected exactly the two public evidence files')
    require(all(p.is_file() and not p.is_symlink() for p in out.iterdir()), 'invalid public evidence file')
    created = json.loads((out/SBOM).read_bytes())['creationInfo']['created']
    dt.datetime.strptime(created, '%Y-%m-%dT%H:%M:%SZ')
    for name, data in documents(ROOT, target, bundle, receipt, created).items():
        require((out/name).read_bytes() == data, f'{name} differs from independently collected materials')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['create', 'verify'])
    parser.add_argument('--target', choices=TARGETS, required=True)
    parser.add_argument('--bundle-dir', type=Path, required=True)
    parser.add_argument('--install-evidence', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    run(args.action, args.target, args.bundle_dir.resolve(), args.install_evidence, args.output)
    print(f'{args.action}: {args.target} UNSIGNED native evidence')
