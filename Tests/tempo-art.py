"""One isolated desktop, an original test FLAC, no account or physical input."""
from base64 import b64decode
import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import zlib

from room_lab import digest, read, run_desktops


def fixture(root, app):
    entry = read(app / "Crate" / "crate.json")[0]
    target = root / "art" / "Input" / "Glass Meridian.flac"
    target.parent.mkdir(parents=True)
    # A geometric test sleeve with a striped horizon. The album title is
    # a tag, deliberately independent of the input file and crate artist.
    sky = "color=c=0x132746:s=160x160:rate=1:duration=1"
    disc = "lte((X-80)*(X-80)+(Y-73)*(Y-73),3280)"
    pattern = "gt(Y,75)*lt(mod(Y+X/8,11),3)"
    def channel(day, dusk, night):
        return f"if({pattern},{night},if({disc},{day},{dusk}))"
    graphic = sky + ",format=rgb24,geq=" + ":".join(
        f"{k}='{formula}'" for k, formula in (
            ("r", channel(255, "23+Y/3", 64)),
            ("g", channel("201-Y/2", "35+Y/8", 219)),
            ("b", channel("78+Y/3", "78+Y/3", 218)),
        )
    )
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
                    "-i", app / "Crate" / entry["path"], "-f", "lavfi", "-i", graphic,
                    "-map", "0:a", "-map", "1:v", "-t", "29", "-c:a", "flac",
                    "-c:v", "png", "-disposition:v:0", "attached_pic",
                    "-metadata:s:v:0", "comment=Cover (front)",
                    "-metadata", "title=Glass Meridian", "-metadata", "artist=Turn Seven",
                    "-metadata", "BPM=174", target], check=True)
    return target


def border_pixels(path, ring):
    # lab_window emits a non-interlaced RGB PNG with one zero-filter IDAT.
    # Inspect the actual desktop, since a computed outline can sit underneath
    # the deck's controls. Allow one physical pixel for native edge rounding.
    data = path.read_bytes()
    w, h = struct.unpack(">II", data[16:24])
    start = data.index(b"IDAT")
    length, = struct.unpack(">I", data[start-4:start])
    pixels = zlib.decompress(data[start+4:start+4+length])
    stride = w*3+1
    assert len(pixels) == stride*h
    left, top, right, bottom = ring["bounds"]
    color = bytes(int(n) for n in re.findall(r"\d+", ring["color"]))

    def matches(x, y):
        i = y*stride+x*3+1
        return pixels[i:i+3] == color

    def horizontal(y):
        return sum(any(matches(x, y+j) for j in (-1, 0, 1))
                   for x in range(left+3, right-3))/(right-left-6)

    def vertical(x):
        return sum(any(matches(x+j, y) for j in (-1, 0, 1))
                   for y in range(top+3, bottom-3))/(bottom-top-6)

    return [horizontal(top), vertical(right-1), horizontal(bottom-1), vertical(left)]


def main(root, app):
    root.mkdir(parents=True, exist_ok=False)
    target = fixture(root, app)
    before = digest(target.read_bytes())
    shots = {name: "art" for name in ("deck-outline", "playlist-insert", "deck-art", "deck-compact")}
    result = run_desktops(root, app, ["art"], "tempo", shots, timeout=60)["art"]
    assert before == result["sleeve"] == digest(target.read_bytes())
    coverage = border_pixels(root / "deck-outline.png", result["ring"])
    result["edgeCoverage"] = coverage
    assert min(coverage) > 0.99, coverage
    assert result["moves"] == 6 and result["wide"]
    ordered = result["ordered"]
    assert len(ordered) == 7 and ordered[0] == ordered[2] == ordered[4] == before
    assert ordered[3] == ordered[6] and len(set(ordered)) == 4
    assert result["afterRemoval"] == ordered[:2] + ordered[3:]
    card = b64decode(result.pop("card").split(",")[1], validate=True)
    assert card[:8] == bytes.fromhex("89504e470d0a1a0a")
    width, height = struct.unpack(">II", card[16:24])
    assert width >= 268 and height >= 62
    (root / "drag-card.png").write_bytes(card)
    result.update(exe_sha256=digest((app / "Selecta.exe").read_bytes()),
                  bitmap=[width, height], original_unchanged=True,
                  method="WebView2 DragEvent, DataTransfer, app bitmap and separate window captures")
    (root / "verified.json").write_text(json.dumps(result, indent=2)+"\n")
    print("PASS local art, deck header, drag bitmap, outline, playlist insertion, repeats, filters, sorting, Wide")


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(strict=True))
