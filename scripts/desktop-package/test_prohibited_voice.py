import base64
import gzip
import io
import tempfile
import unittest
import zipfile
from pathlib import Path

from scan import Scanner, ScanError
from voice_guard import verify_embedded


class ProhibitedVoiceTests(unittest.TestCase):
    def test_reports_every_offender_including_renamed_and_nested_payloads(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            nested = io.BytesIO()
            with zipfile.ZipFile(nested, 'w', zipfile.ZIP_DEFLATED) as archive:
                archive.writestr('voices/en_dict', b'data')
                archive.writestr('assets/neutral', b'x' * (1024 * 1024 - 5) + b'espeak_ng_Initialize')
            (root / 'resources.bin').write_bytes(gzip.compress(nested.getvalue()))
            (root / 'other.bin').write_bytes(bytes.fromhex('01480100225600004a01010000000000'))
            with self.assertRaises(ScanError) as caught:
                Scanner().tree(root)
            for name in ('resources.bin!decoded!voices/en_dict', 'resources.bin!decoded!assets/neutral', 'other.bin'):
                self.assertIn(name, str(caught.exception))

    def test_accepts_prose_settings_and_unrelated_speech_runtime(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            (root / 'NOTICE.txt').write_text('We removed "phonemizer" and `espeak-ng`. Previously used '
                                             'espeak_ng_external/src/libespeak-ng/ and @diffusionstudio/piper-wasm.')
            (root / 'party_dict').write_text('bespeak\nbespeaks\ndoublespeak\n')
            (root / 'piper-design.svg').write_text('<svg/>')
            (root / 'settings.js').write_text('export const labels = ["eSpeak", "Piper", "WeSpeakerResNetModel"];')
            (root / 'voice.wasm').write_bytes(b'\0asm\1\0\0\0OrtRun\0')
            Scanner().tree(root)

    def test_embedded_data_url_can_cross_read_boundaries(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            prefix = b' ' * (1024 * 1024 - 20) + b'const asset="data:application/wasm;base64,'
            path = root / 'bundle.js'
            path.write_bytes(prefix + base64.b64encode(b'\0asm\1\0\0\0OrtRun') + b'";')
            Scanner().tree(root)
            payload = b'\0asm\1\0\0\0' + bytes(1024 * 1024) + b'espeak_SetVoiceByName\0'
            path.write_bytes(prefix + base64.b64encode(payload) + b'";')
            with self.assertRaisesRegex(ScanError, r'bundle.js!data-url@\d+: espeak_SetVoiceByName'):
                Scanner().tree(root)

    def test_rejects_package_identity_in_renamed_archive(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            with zipfile.ZipFile(root / 'vendor.dat', 'w') as archive:
                archive.writestr('package/package.json', '{"name":"phonemizer","version":"1.2.1"}')
            with self.assertRaisesRegex(ScanError, 'vendor.dat!package/package.json: package identity phonemizer'):
                Scanner().tree(root)

    def test_flags_compiled_dictionary_after_rename_but_not_an_integer_prefix(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / 'anonymous'
            header = bytes.fromhex('0004000008040000')
            path.write_bytes(header + bytes(1024) + b'\x07')
            Scanner().tree(path.parent)
            path.write_bytes(header + bytes(1024) + b'\x06en\x00')
            with self.assertRaisesRegex(ScanError, 'anonymous: compiled eSpeak dictionary'):
                Scanner().tree(path.parent)

    def test_scans_brotli_asset_bytes_instead_of_compressed_strings(self):
        with tempfile.TemporaryDirectory() as work:
            path = Path(work) / 'voice.js.br'
            path.write_bytes(bytes.fromhex('1b1700f88dd459cd1f9be5d7195e95b9d52ae0142e09f9f199a400'))
            with self.assertRaisesRegex(ScanError, 'voice.js.br!voice.js: espeak_ng_Initialize'):
                Scanner().tree(path.parent)

    def test_stale_executable_and_wrong_frontend_cannot_attest_clean_staged_tree(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            boot, generated = root / 'boot assets', root / 'tauri-codegen-assets'
            boot.mkdir()
            generated.mkdir()
            source, blob = boot / 'index.html', generated / 'hash.html'
            source.write_text('<!doctype html><html></html>')
            blob.write_bytes(bytes.fromhex('1b1b00f8a55e7872114684c9020ec0e06e00'))
            binary, depfile = root / 'desktop', root / 'desktop.d'
            deps = ' '.join(str(p).replace(' ', '\\ ') for p in (source, blob))
            depfile.write_text(f'{binary}: {deps}\n')
            binary.write_bytes(b'prefix/index.html' + blob.read_bytes())
            verify_embedded(binary, depfile, boot)
            binary.write_bytes(b'prefix/index.html' + b'stale encoded content')
            with self.assertRaisesRegex(ScanError, 'missing compiled Tauri asset'):
                verify_embedded(binary, depfile, boot)
            other = root / 'other'
            other.mkdir()
            (other / 'index.html').write_text('unrelated')
            with self.assertRaisesRegex(ScanError, 'not the compiled input'):
                verify_embedded(binary, depfile, other)


if __name__ == '__main__':
    unittest.main()
