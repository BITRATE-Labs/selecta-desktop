"""Check the actual decoded example audio against independent score times."""
from pathlib import Path
import hashlib
import json
import subprocess
import sys
import tempfile

crate = Path(sys.argv[1]).resolve(strict=True)
detector = Path("target/release/examples/rhythm-lab.exe").resolve(strict=True)
tracks = []
for catalog in ("crate.json", "studies.json"):
    tracks.extend(json.loads((crate / catalog).read_text(encoding="utf-8-sig")))
assert len(tracks) == 24
files = [(crate / row["path"]).resolve(strict=True) for row in tracks]
assert all(f.parent == crate for f in files)


def run(spec, *args):
    return subprocess.check_output(
        [str(detector), out, *args], text=True, timeout=90,
        input="".join(json.dumps(row) + "\n" for row in spec),
    ).splitlines()


with tempfile.TemporaryDirectory(dir="work") as out:
    lengths = run([[i, str(f)] for i, f in enumerate(files)])
    data = [list(map(int, row.split())) for row in lengths]
    assert all(i == j and n > 0 for j, (i, n, _) in enumerate(data))
    detected = list(map(json.loads, run(data, "--detect")))

offsets = []
drops = []
for i, (prediction, row, path) in enumerate(zip(detected, tracks, files, strict=True)):
    assert hashlib.sha256(path.read_bytes()).hexdigest() == row["id"]
    assert prediction and prediction["recommended"], (row["title"], prediction)
    # Four hand-scored breakbeat originals drop after 32 bars. The other
    # twenty studies drop after 16. This expectation never reads deck cues.
    target = (128 if i < 4 else 64) * 60 * 48000 / row["marks"]["bpm"]
    delta = abs(prediction["grid"]) / 48
    assert delta <= 10 and abs(prediction["bpm"] - row["marks"]["bpm"]) < .01
    assert prediction["bar_offset"] == prediction["phrase_offset"] == 0
    cue = min(abs(c["at"]-target) for c in prediction["cues"] if c["kind"] == "drop")
    assert cue/48 <= 10, (row["title"], cue/48)
    assert all(c["at"] > 0 or c["kind"] == "intro" for c in prediction["cues"])
    offsets.append(delta)
    drops.append(cue/48)
result = {
    "files": len(tracks),
    "tempo": "within 0.01 BPM",
    "maxFirstBeatMs": round(max(offsets), 3),
    "maxDropMs": round(max(drops), 3),
    "input": "Original crate decoded to stereo power bands. No tempo or cue labels entered detection.",
}
print(json.dumps(result))
if len(sys.argv) > 2:
    Path(sys.argv[2]).write_text(json.dumps(result, indent=2) + "\n", encoding="utf8")
