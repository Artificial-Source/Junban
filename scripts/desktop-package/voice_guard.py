"""Audit shipped frontend trees; bind the scanned Tauri inputs to the packaged binary.

The renderer is a loose dist resource (install.py compares every byte). Only
frontendDist, currently boot/, is compiled into the executable. Native package
inspection uses install.py's expanded DEB, mounted DMG, and extracted NSIS.
"""
import argparse
import hashlib
import io
import json
import mmap
import sys
from pathlib import Path

from scan import Scanner, ScanError, brotli_decode, hash_file

ROOT = Path(__file__).resolve().parents[2]


def frontend(tauri):
    value = json.loads((tauri / 'tauri.conf.json').read_bytes())['build']['frontendDist']
    if not isinstance(value, str) or not (tauri / value).is_dir():
        raise ScanError('expected a local Tauri frontendDist directory')
    return (tauri / value).resolve()


def verify_embedded(binary, depfile, directory):
    """Tauri generate_context! emits include_bytes! for both source and blob.

    Use only *this build's* Cargo dependencies, not a glob of cached builds.
    Tauri rewrites HTML for CSP, so a search for original HTML is not proof.
    Check each asset key and exact compiled blob in the executable, decompress
    and scan those linked bytes too. No reliance on a binary strings scan alone.
    """
    Scanner().tree(directory)
    sources = {p.resolve() for p in directory.rglob('*') if p.is_file()}
    # Cargo's make-style depfile escapes spaces. Windows verbatim paths from
    # Tauri canonicalization and Cargo's normal drive paths refer to the same file.
    rule = depfile.read_text(encoding='utf-8').split(': ', 1)[1]
    paths = {Path(s.replace('\0', ' ').removeprefix('\\\\?\\')).resolve() for s in
             rule.strip().replace('\\ ', '\0').split()}
    blobs = sorted(p for p in paths if p.parent.name == 'tauri-codegen-assets')
    if not sources or not sources <= paths:
        raise ScanError(f'frontendDist is not the compiled input: {directory}')
    if not blobs or {p.suffix for p in blobs} != {p.suffix for p in sources}:
        raise ScanError('compiled Tauri asset inventory does not match frontendDist')
    source_hashes = {p.relative_to(directory).as_posix(): hash_file(p) for p in sorted(sources)}
    linked = {}
    unmodified = set()
    with binary.open('rb') as handle, mmap.mmap(handle.fileno(), 0, access=mmap.ACCESS_READ) as image:
        for name in source_hashes:
            if image.find(('/' + name).encode()) == -1:
                raise ScanError(f'{binary.name}: missing embedded asset key {name}')
        for blob in blobs:
            compressed = blob.read_bytes()
            if not compressed or image.find(compressed) == -1:
                raise ScanError(f'{binary.name}: missing compiled Tauri asset {blob.name}')
            decoded = brotli_decode(compressed)
            Scanner().inspect(io.BytesIO(decoded), f'{binary.name}!{blob.name}', 0)
            unmodified.add((blob.suffix, hashlib.sha256(decoded).hexdigest()))
            linked[blob.name] = hashlib.sha256(compressed).hexdigest()
    for name, digest in source_hashes.items():
        suffix = Path(name).suffix
        if suffix != '.html' and (suffix, digest) not in unmodified:
            raise ScanError(f'{binary.name}: embedded bytes differ from frontendDist/{name}')
    return {'frontendDist_sha256': source_hashes, 'linked_brotli_sha256': linked}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path, help='fresh production renderer dist')
    parser.add_argument('--tauri', action='store_true', help='also scan frontendDist before Tauri codegen')
    opts = parser.parse_args()
    directories = [opts.directory]
    if opts.tauri:
        directories.append(frontend(ROOT / 'src-tauri'))
    for directory in directories:
        result = Scanner().tree(directory)
        if not result['files'] or not (directory / 'index.html').is_file():
            raise ScanError(f'empty or incomplete frontend: {directory}')
        print(f"Scanned {directory}: {result['files']} files including {result['nested_archives']} archives")


if __name__ == '__main__':
    try:
        main()
    except ScanError as error:
        sys.exit(str(error))
