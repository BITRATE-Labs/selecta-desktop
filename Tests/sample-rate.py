"""Test the deck signal at exact frequencies, independently of any resampler."""

import argparse
from array import array
from hashlib import sha256
import json
import math
from pathlib import Path
from struct import pack
import subprocess
import sys
import wave

parser = argparse.ArgumentParser()
parser.add_argument("dir", type=Path)
parser.add_argument("--exe", default="target/release/format-check.exe")
args = parser.parse_args()
assert sys.byteorder == "little"
args.dir.mkdir(parents=True, exist_ok=False)

# Each channel is a separate sinusoid. Use 24-bit AIFF at 44.1 and 48 kHz,
# WAV for the other source rates. No microphone or physical output is used.
tone_pairs = [
    (44100, 1000, 15000),
    (44100, 10000, 19000),
    (48000, 15000, 21000),
    (22050, 500, 8500),
    (32000, 5000, 13000),
    (96000, 18000, 30000),
    (192000, 32000, 82000),
]
volume = 0.5
files = {}
for i, (rate, *tones) in enumerate(tone_pairs):
    file = args.dir / (f"tones-{i}" + (".aiff" if rate in (44100, 48000) else ".wav"))
    n = rate // 4
    big = file.suffix == ".aiff"
    samples = b"".join(
        round((1 << 23) * volume * math.sin(math.tau * freq * j / rate)).to_bytes(
            3, "big" if big else "little", signed=True
        )
        for j in range(n)
        for freq in tones
    )
    if big:
        # Both rates have a 16-bit integer part in extended precision.
        comm = pack(">HIHHQ", 2, n, 24, 16383 + 15, rate << 48)
        form = b"AIFFCOMM" + pack(">I", len(comm)) + comm
        form += b"SSND" + pack(">III", len(samples) + 8, 0, 0) + samples
        file.write_bytes(b"FORM" + pack(">I", len(form)) + form)
    else:
        with wave.open(str(file), "wb") as output:
            output.setparams((2, 3, rate, n, "NONE", "PCM"))
            output.writeframes(samples)
    files[file.name] = (rate, tones, sha256(file.read_bytes()).hexdigest())

result = json.loads(subprocess.check_output([args.exe, args.dir]))
assert {r["file"] for r in result} == set(files)
table = []
for row in sorted(result, key=lambda r: r["file"]):
    name = row["file"]
    rate, tones, digest = files[name]
    frames = round((rate // 4) * 48000 / rate)
    assert row["ended"] and row["frames"] == frames, row
    data = array("f", (args.dir / (name + ".f32")).read_bytes())
    assert len(data) == 2 * frames
    assert sha256((args.dir / name).read_bytes()).hexdigest() == digest
    for channel, freq in enumerate(tones):
        # Remove both ends. The remaining 0.2 s is an integral number
        # of cycles. The expected output above 24 kHz is silence.
        interval = range(1200, 10800)
        observed = data[2 * interval.start + channel : 2 * interval.stop : 2]
        expected = [
            volume * math.sin(math.tau * freq * j / 48000) if freq < 24000 else 0
            for j in interval
        ]
        sq = sum((x - y) ** 2 for x, y in zip(observed, expected, strict=True))
        rel = math.sqrt(2 * sq / len(interval)) / volume
        power = math.sqrt(2 * sum(x * x for x in observed) / len(interval)) / volume
        def db(x):
            return round(20 * math.log10(max(1e-9, x)), 3)

        entry = {
            "rate": rate,
            "tone": freq,
            "output_db": db(power),
            "error_db": db(rel),
            "source": name,
            "ok": rel < 0.001,
        }
        table.append(entry)
        print(rate, freq, "Hz. Output", db(power), "dB. Error", db(rel), "dB.")
(args.dir / "sample-rate.json").write_text(json.dumps(table, indent=2))
assert all(r["ok"] for r in table), "Signal error above -60 dB"
