"""Signatures of prohibited *implementations*, not a ban on words like 'Piper'."""
import hashlib
import json
import re

# Release chunk sizes/hashes measured at d5537aa487; unbundled worker/model
# hashes from its source inventory and pinned model manifest. Hash by candidate
# length only; inspect symbols and formats at every length (rebuilds can vary).
HASHES = {
    635212: 'b777cd107a91d2bcc6a1ea46f2c26a662a7407394fe84589198aeaa83dd7a9d6',  # Piper WASM
    18077249: '29f1025eb23a5b5c192cd14a6efbce4509402ff265405072ee6f7d1a09b78f8c',  # data pack
    1330122: '9defa20c8c2cf2d1fa178128626495a1bb5f325ee1a3401ab2a6001b0a8d4934',  # Kokoro wrapper
    1329920: '7cd4c40fcb7caa42e4cb939579cf15b400e6083e8a2e7418854c6ab6dabdefdb',  # worker graph
    4227: 'ff8af52ce8664ade2b4551541f4e9fd3fd4ce4811faf5bdc944601dd61ecfd0b',  # worker entrypoint
    890802: '6262621f3f8267fb61ef41fe7af75b8fe7e2315d6c9092afd29d7629bb21a60b',  # worker data
    63531379: '6f52a751e2349abe7a76735eb09dc1875298c77ea2342ffd2fef79ff81b87f22',  # Piper weights
    4972: '141d612cc0a95ed7efc1ca936b845c2364967f2e9217c5dbfcf69fc4d6c65860',  # model config
}
PACKAGES = {'@diffusionstudio/piper-wasm', '@mintplex-labs/piper-tts-web', 'espeak-ng', 'phonemizer',
            'piper-tts', 'piper-phonemize'}
NAMES = re.compile(r'(?:lib)?espeak(?:[-_]?ng)?(?:[._-].*)?|phonemizer(?:[._@-].*)?|'
                   r'libpiper(?:_phonemize)?\.(?:so(?:\.\d+)*|dylib|dll)|'
                   r'(?:load-)?piper(?:\.(?:exe|worker[.-].+)|[-_](?:tts|wasm|phonemize|voices)(?:[._-].*)?|'
                   r'(?:-[\w-]{8}){1,2}\.js)?|en_US-ljspeech-medium\.onnx(?:\.json)?|'
                   r'phon(?:tab|index|data)(?:-manifest)?|(?:[a-z]{2,3}|piqd)_dict', re.I)
# From the eSpeak-generated files in piper_phonemize.data. The common first
# four bytes of phonindex/phondata alone are just a version, not a signature.
HEADERS = {
    bytes.fromhex('01480100225600004a010100'): 'phondata',
    bytes.fromhex('0148010000a1d58300000000'): 'phonindex',
    bytes.fromhex('80000000230000006261736500000000'): 'phontab',
}
# Exact worker data prefix also detects a renamed/minified bundle without
# depending on import names. No generic calls to phonemize or Kokoro ban.
WORKER_DATA = b'H4sIAAAAAAAAA3S8a3Qb13UwemgPxgCJIQbEQJFiMt9oBkzcVNU8QmVALnKt'
SYMBOLS = re.compile(rb'espeak_(?:ng_)?[A-Z][A-Za-z0-9_]{2,40}|'
                     rb'emscripten_bind_eSpeakNGWorker|/usr/share/espeak-ng-data|espeakng\.worker\.data|'
                     rb'libespeak(?:-ng)?\.(?:so|dll|dylib)|["\'`]/?espeak-ng-data["\'`/]|'
                     rb'(?:\b(?:import|from|require)\s*\(?\s*|=|/node_modules/)["\'`]?'
                     rb'(?:@diffusionstudio/piper-wasm|@mintplex-labs/piper-tts-web|rhasspy/piper-voices|'
                     rb'phonemizer|espeak-ng|piper-phonemize)(?:["\'`/@])|'
                     rb'(?:createPiperPhonemize|createLocalPiperClient|loadPiperEngine|piper::phonemize)|'
                     rb'["\'`](?:[/.\w@-]{0,160}/)?(?:piper_phonemize|piper-tts-web|load-piper)[._-][\w.-]{1,120}["\'`]')


def dictionary(stream, header, size):
    # Native dictionary format: 1024 length-prefixed hash buckets, each
    # terminated by zero, followed at the declared offset by pronunciation rules.
    if not header.startswith(b'\x00\x04\x00\x00'):
        return False
    end = int.from_bytes(header[4:8], 'little')
    if not 1032 <= end < size:
        return False
    stream.seek(8)
    remaining, skip, buckets = end - 8, 0, 0
    while remaining:
        block = stream.read(min(remaining, 64 * 1024))
        remaining -= len(block)
        while skip < len(block):
            length = block[skip]
            buckets += length == 0
            skip += length or 1
        skip -= len(block)
    return not skip and buckets == 1024 and stream.read(1) == b'\x06'


def path_reason(label):
    for part in re.split(r'[/!\\]', label):
        if not part.lower().endswith(('.txt', '.md')) and NAMES.fullmatch(part):
            return f'component/data path {part}'
    return None


def manifest_reason(stream):
    manifest = json.load(stream)
    if isinstance(manifest, dict) and manifest.get('name') in PACKAGES:
        return f"package identity {manifest['name']}"
    return None


def header_reason(stream, header, size):
    for magic, name in HEADERS.items():
        if header.startswith(magic):
            return f'{name} data header'
    if dictionary(stream, header, size):
        return 'compiled eSpeak dictionary'
    return None


def content_reason(data, prose):
    # Fast literal filter before regex on large unrelated native/ONNX files.
    # A notice may cite exact upstream symbols/paths. Still recognize a
    # generated JS worker or its data in a file dressed up as documentation.
    if (not prose or b'function(' in data or b'function ' in data or b'=>' in data) and any(
            word in data for word in (b'espeak', b'eSpeak', b'piper', b'Piper', b'phonemizer')):
        if match := SYMBOLS.search(data):
            return match[0].decode('ascii')
    if WORKER_DATA in data:
        return 'phonemizer worker dictionary blob'
    return None


def candidate_digest(size):
    return hashlib.sha256() if size in HASHES else None
