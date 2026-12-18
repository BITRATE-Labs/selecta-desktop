"""Check long edits without writing a second uncompressed copy."""

import argparse
import hashlib
import json
import pathlib
import struct
import subprocess
import sys
import time

p = argparse.ArgumentParser()
p.add_argument("directory", type=pathlib.Path)
p.add_argument("--exe", default="target/release/format-check.exe")
args = p.parse_args()
d = args.directory.resolve()
d.mkdir(parents=True, exist_ok=False)
if sys.platform == "win32":
    subprocess.run(
        ["compact.exe", "/C", "/Q", str(d)], check=True, stdout=subprocess.DEVNULL
    )
cases = {"long.wav": 59 * 60, "long.flac": 68 * 60}


def levels(second):
    return 4096 + second, -8192 + second


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


hashes = {}
for name, seconds in cases.items():
    with subprocess.Popen(
        [
            "ffmpeg",
            "-loglevel",
            "error",
            "-nostdin",
            "-f",
            "s16le",
            "-ar",
            "44100",
            "-ac",
            "2",
            "-i",
            "pipe:0",
            d / name,
        ],
        stdin=subprocess.PIPE,
    ) as process:
        for second in range(seconds):
            process.stdin.write(struct.pack("<hh", *levels(second)) * 44100)
        process.stdin.close()
        assert process.wait() == 0
    hashes[name] = digest(d / name)
start = time.monotonic()
data = json.loads(subprocess.check_output([args.exe, d, "--segments"]))
elapsed = time.monotonic() - start
assert {r["file"] for r in data} == set(cases)
for row in data:
    name = row["file"]
    assert row["ended"] and row["frames"] == cases[name] * 48000, row
    assert [a["frame"] for a in row["samples"]] == [
        0,
        row["frames"] // 2,
        row["frames"] - 480,
    ], row
    for s in row["samples"]:
        for k in ["first", "last"]:
            for got, v in zip(s[k], levels(s["frame"] // 48000), strict=True):
                assert abs(got - v / 32768) < 0.000001, (name, s, k, got, v)
    assert hashes[name] == digest(d / name)
    print("PASS", name, cases[name] // 60, "min", row["frames"], "frames")
(d / "results.json").write_text(
    json.dumps(
        {"seconds_to_decode_both": elapsed, "matches": data, "source_sha256": hashes},
        indent=2,
    )
)
