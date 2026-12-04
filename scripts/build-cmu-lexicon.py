"""Compile the pinned CMUdict source to a sorted, single-pronunciation Kokoro lexicon.

Usage: python3 scripts/build-cmu-lexicon.py /path/to/cmudict.dict
Source URL, input digest and redistribution terms are in public/licenses/sources.json.
"""
import hashlib
import re
import sys
from pathlib import Path

SOURCE_SHA256 = "81917843c7f44ce2b094ac63873c2c7a4cf802040792c455ba3ca406891c3d22"
TARGET = Path(__file__).resolve().parents[1] / "src/ui/voice/local/engines/cmudict-en-us.txt"
# ARPAbet to the American English symbols in the pinned Kokoro tokenizer.
PHONES = dict(item.split(":") for item in (
    "AA:ɑː AE:æ AH:ʌ AO:ɔː AW:aʊ AY:aɪ B:b CH:ʧ D:d DH:ð EH:ɛ ER:ɜːɹ "
    "EY:eɪ F:f G:ɡ HH:h IH:ɪ IY:iː JH:ʤ K:k L:l M:m N:n NG:ŋ OW:oʊ OY:ɔɪ "
    "P:p R:ɹ S:s SH:ʃ T:t TH:θ UH:ʊ UW:uː V:v W:w Y:j Z:z ZH:ʒ"
).split())


def phone(symbol):
    if symbol == "AH0":
        return "ə"
    if symbol == "ER0":
        return "ɚ"
    return {"1": "ˈ", "2": "ˌ"}.get(symbol[-1], "") + PHONES[symbol.rstrip("012")]


def compile_dictionary(source):
    if hashlib.sha256(source).hexdigest() != SOURCE_SHA256:
        raise ValueError("not the approved CMUdict input")
    entries = {}
    for line in source.decode("ascii").splitlines():
        word, *symbols = line.split("#", 1)[0].split()
        if re.fullmatch("[a-z]+(?:'[a-z]+)*", word):
            entries[word] = "".join(map(phone, symbols))
    return "".join(f"{word}\t{entries[word]}\n" for word in sorted(entries))


if __name__ == "__main__":
    TARGET.write_bytes(compile_dictionary(Path(sys.argv[1]).read_bytes()).encode())
