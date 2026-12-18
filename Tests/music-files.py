"""Only synthetic audio. Independent decode and sample comparison via FFmpeg."""

import argparse
import array
import hashlib
import json
import math
import pathlib
import struct
import subprocess
import wave

p = argparse.ArgumentParser()
p.add_argument("directory", type=pathlib.Path)
p.add_argument("--exe", default="target/release/format-check.exe")
args = p.parse_args()
d = args.directory.resolve()
d.mkdir(parents=True, exist_ok=False)
source = d / "origin.wav"
with wave.open(str(source), "wb") as out:
    out.setparams((2, 2, 48000, 0, "NONE", ""))

    def tone(i, side):
        t = i / 48000
        f = [349, 779][side]
        pitch = f + (int(t * 4) % 4) * 107
        return int(
            11000
            * math.sin(2 * math.pi * pitch * t)
            * min(1, (t % 0.25) * 90, (0.25 - t % 0.25) * 120)
        )

    out.writeframes(
        b"".join(struct.pack("<hh", tone(i, 0), tone(i, 1)) for i in range(48000 * 2))
    )
cases = [
    ("song.aif", "pcm_s16be", 44100),
    ("long.AIFF", "pcm_s24be", 48000),
    ("twentyfour.aiff", "pcm_s24be", 44100),
    ("sixteen.aiff", "pcm_s16be", 48000),
    ("wav24.wav", "pcm_s24le", 44100),
    ("wav32.wav", "pcm_s32le", 48000),
    ("mono-wave.wav", "pcm_s16le", 44100),
    ("mono-float.wav", "pcm_f32le", 48000),
    ("float-stereo.wav", "pcm_f32le", 44100),
    ("flac24.flac", "flac", 48000),
    ("compressed.aifc", "pcm_s16le", 48000),
    ("float.aifc", "pcm_f32be", 48000),
    ("wide.wave", "pcm_f32le", 96000),
    ("cased.OGA", "flac", 48000),
    ("aac.m4a", "aac", 44100),
    ("mono.m4a", "aac", 22050),
    ("apple.m4a", "alac", 48000),
    ("album.flac", "flac", 44100),
    ("mpeg.mp3", "libmp3lame", 44100),
    ("mpeg32.mp3", "libmp3lame", 32000),
    ("mpeg48.mp3", "libmp3lame", 48000),
    ("mono24.wav", "pcm_s24le", 44100),
    ("wide24.wav", "pcm_s24le", 96000),
    ("float48.wav", "pcm_f32le", 48000),
    ("narrow32.wav", "pcm_s32le", 44100),
    ("short16.flac", "flac", 48000),
    ("short24.flac", "flac", 44100),
    ("layer2.mp2", "mp2", 48000),
    ("raw.aac", "aac", 48000),
    ("song.ogg", "libvorbis", 48000),
    ("sound.opus", "libopus", 48000),
    ("audiovideo.webm", "libopus", 48000),
    ("mono.mka", "libopus", 48000),
    ("stereo.mkv", "libopus", 48000),
    ("tagged.flac", "flac", 44100),
    ("aacvideo.mp4", "aac", 44100),
    ("cafe.caf", "pcm_s16be", 48000),
    ("container.mka", "flac", 48000),
]


def ffmpeg(*cmd):
    return subprocess.check_output(["ffmpeg", "-loglevel", "error", "-nostdin", *cmd])


for name, codec, rate in cases:
    extra = []
    if name.startswith("mono"):
        extra = ["-af", "pan=mono|c0=c0"]
    if name.endswith((".mp4", ".webm")):
        extra = [
            "-f",
            "lavfi",
            "-i",
            "color=c=blue:r=2:size=80x64:duration=2",
            "-map",
            "1:v",
            "-map",
            "0:a",
            "-c:v",
            "libvpx-vp9" if name.endswith("webm") else "mpeg4",
        ]
    if name in ("flac24.flac", "short24.flac"):
        extra += ["-sample_fmt", "s32"]
    if name.endswith(".aifc"):
        extra += ["-f", "aiff"]
    if name.endswith(".wave"):
        extra += ["-f", "wav"]
    if name.endswith(".OGA"):
        extra += ["-f", "ogg"]
    if name.endswith((".aiff", ".aif", ".AIFF", ".aifc")):
        extra += ["-write_id3v2", "1"]
    ffmpeg(
        "-i",
        source,
        *extra,
        "-metadata",
        "title=Practice study",
        "-metadata",
        "artist=Signal workshop",
        "-metadata",
        "BPM=174",
        "-metadata",
        "INITIALKEY=Am",
        "-ar",
        str(rate),
        "-ac",
        "1" if name.startswith("mono") else "2",
        "-c:a",
        codec,
        d / name,
    )
# FLAC under an ID3 tag, as well as native Vorbis comments.
tagged = d / "tagged.flac"
tagged.write_bytes(
    b"ID3\x03\0\0\0\0\0\x16TIT2\0\0\0\x0c\0\0\0Test Record" + tagged.read_bytes()
)
(d / "._junk.wav").write_bytes(b"\x00\x05\x16\x07" + bytes(80))


def originals():
    return {
        file.name: hashlib.sha256(file.read_bytes()).hexdigest()
        for file in d.iterdir()
        if file.suffix != ".f32"
    }


before = originals()
rows = json.loads(subprocess.check_output([args.exe, d, '--excerpts']))
assert originals() == before and len(rows) == len(cases) + 1
for row in rows:
    file = d / row["file"]
    if "error" in row:
        continue
    data = array.array("f", file.with_name(file.name + ".f32").read_bytes())
    ref = array.array(
        "f",
        ffmpeg(
            "-i", file, "-map", "0:a:0", "-ar", "48000", "-ac", "2", "-f", "f32le", "-"
        ),
    )
    row["reference_frames"] = len(ref) // 2
    preview = row["excerpt"]
    assert preview["frames"] == row["frames"] == len(data) // 2
    assert preview["start"] == row["frames"] // 3 + 1
    assert preview["heard"] == row["frames"] - preview["start"]
    assert preview["max_error"] <= 1e-6 and not preview["master_leak"]
    if file.suffix.lower() in (".aiff", ".aif", ".aifc"):
        assert len(data) == len(ref) == 192000, (
            "AIFF included a metadata chunk in the samples"
        )
        assert row["tags"] == {
            "artist": "Signal workshop",
            "title": "Practice study",
            "bpm": 174,
            "key": "Am",
            "tagged": True,
        }, row
        assert max(map(abs, data[-32:])) < 0.1, "AIFF trailing click"
    if file.suffix in (".webm", ".opus", ".mkv") or file.name == "mono.mka":
        assert len(data) == len(ref) == 192000, ("Opus gapless trim", row)
    if file.suffix in (".mp4", ".m4a"):
        assert abs(len(data) // 2 - 96000) < 48, "Leading AAC delay or padding"
    # Frequency signature changes four times a second. Compare the
    # 8 disjoint regions on BOTH channels. Includes a continuous tail.
    n = len(data) // 2
    assert n > 0 and len(data) % 2 == 0

    def signature(a):
        window = range(8)
        bands = [349, 456, 563, 670, 779, 886, 993, 1100]
        res = []
        for i in window:
            lo = 2400 + i * 6000
            for side in range(2):
                part = a[lo * 2 + side : lo * 2 + 3400 : 2]
                vals = [
                    abs(
                        sum(
                            v
                            * complex(
                                math.cos(t * f * math.tau / 48000),
                                math.sin(t * f * math.tau / 48000),
                            )
                            for t, v in enumerate(part)
                        )
                    )
                    for f in bands
                ]
                res.append(bands[vals.index(max(vals))] if max(vals) > 35 else None)
        return res

    actual, expected = signature(data), signature(ref)
    row["correct_tones"] = sum(
        a == b and a is not None for a, b in zip(actual, expected)
    )
    row["peak"] = round(max(map(abs, data)), 6)
    row["correlation"] = []
    for k in (0, 1):
        lo = 2 * 1000 + k
        end = 2 * (min(len(ref) // 2, n) - 1000)
        a = data[lo:end:2]
        b = ref[lo:end:2]
        v = (
            sum(x * y for x, y in zip(a, b))
            / (sum(x * x for x in a) * sum(y * y for y in b)) ** 0.5
        )
        row["correlation"].append(round(v, 6))
    row["ok"] = (
        min(row["correlation"]) > 0.991
        and row["ended"]
        and abs(n - len(ref) // 2) < 3800
        and row["correct_tones"] == 16
        and 0.1 < row["peak"] < 1.0
    )
proof = d / "formats.json"
proof.write_text(json.dumps(rows, indent=2))
for row in rows:
    print(row["file"], "PASS" if row.get("ok") else row)
assert all(row.get("ok") for row in rows)
