"""Subset the pinned Outfit variable font to the Latin and Latin Extended web font Junban ships.

Usage: python3 -m pip install fonttools brotli
       python3 scripts/build-outfit-font.py /path/to/Outfit[wght].ttf
Source URL, input digest and licence (SIL OFL 1.1) are in public/licenses/sources.json.
The interface uses weights 300 through 700 only, so the weight axis is cut to that range.
"""
import hashlib
import io
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SOURCE_SHA256 = "fc7287273e66929776e2ba54f144fe699080bec29f61bf649d70d871468aeade"
TARGET = Path(__file__).resolve().parents[1] / "src/fonts/outfit-latin-variable.woff2"
# Keep in step with the unicode-range of the @font-face rule in src/index.css.
RANGES = (
    "0000-00FF,0100-02FF,0304,0308,0329,1D00-1DBF,1E00-1EFF,2000-206F,2113,2122,2191,2193,"
    "2212,2215,20A0-20C0,2C60-2C7F,A720-A7FF,FEFF,FFFD"
)
# Kerning, ligatures, marks and the numeral features the interface relies on (tabular-nums).
FEATURES = ["kern", "liga", "ccmp", "mark", "mkmk", "rvrn", "tnum", "pnum", "frac"]


def code_points(ranges):
    for item in ranges.split(","):
        first, _, last = item.partition("-")
        yield from range(int(first, 16), int(last or first, 16) + 1)


def build(source):
    if hashlib.sha256(source.read_bytes()).hexdigest() != SOURCE_SHA256:
        raise ValueError("not the approved Outfit source")
    # Keep the head table's timestamps so the same source always gives the same bytes.
    limited = instancer.instantiateVariableFont(TTFont(source, recalcTimestamp=False), {"wght": (300, 700)})
    # Subsetting the instancer's in-memory tables fails on glyph variations; round-trip them.
    buffer = io.BytesIO()
    limited.save(buffer)
    buffer.seek(0)
    font = TTFont(buffer, recalcTimestamp=False)
    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = FEATURES
    options.notdef_outline = True
    options.hinting = False
    options.desubroutinize = True
    # Copyright, family, version, designer, licence and licence URL records only.
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14]
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=list(code_points(RANGES)))
    subsetter.subset(font)
    font.flavor = "woff2"
    font.save(TARGET)


if __name__ == "__main__":
    build(Path(sys.argv[1]))
    print(f"{TARGET} {TARGET.stat().st_size} bytes")
