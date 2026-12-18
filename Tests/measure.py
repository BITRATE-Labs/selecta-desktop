"""Independent common-clock WAVs. No MIDI, audio devices or real recordings."""

import csv
import hashlib
import json
import math
from pathlib import Path
import struct
import subprocess
import sys
import wave

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2]).resolve(strict=True)
root.mkdir()
tone = root / "Cue test.wav"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run(code, *args):
    proc = subprocess.run([app, *args], capture_output=True, text=True, timeout=20)
    assert proc.returncode == code, (proc.stdout, proc.stderr)
    return proc.stdout + proc.stderr


run(0, "--tone", tone)
with wave.open(str(tone), "rb") as w:
    assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (48000, 2, 2)
    assert w.getnframes() == 4 * 48000
    raw = w.readframes(w.getnframes())
    cue = list(struct.iter_unpack("<hh", raw))
    assert cue[0] == (2048, 2048)
    assert all(a == b and abs(b) <= 2048 for a, b in cue)
    assert all(a == 0 for a, _ in cue[1152:])

initial = sha(tone)
run(1, "--tone", tone)
assert sha(tone) == initial


def capture(rate, channels, width, mode):
    """Synthesize independently timed contact pulses and audio returns."""
    path = root / f"{mode}-{rate}.wav"
    unit = channels * width
    sample = rate // 1000
    stride = rate * 320 // 1000
    n = 99 if mode == "short" else 100
    enc = 3 if width == 4 else 1
    length = unit * (stride * n + rate // 10)
    expected = []
    with path.open("xb") as w:
        w.write(
            struct.pack(
                "<4sI4s4sIHHIIHH4sI",
                b"RIFF",
                36 + length,
                b"WAVE",
                b"fmt ",
                16,
                enc,
                channels,
                rate,
                rate * unit,
                unit,
                8 * width,
                b"data",
                length,
            )
        )
        w.write(bytes(rate // 10 * unit))
        for k in range(1, n + 1):
            samples = bytearray(stride * unit)

            def write(frame, ch, v):
                offset = frame * unit + ch * width
                if width == 4:
                    struct.pack_into("<f", samples, offset, v)
                else:
                    count = round(v * (2 ** (8 * width - 1)))
                    samples[offset : offset + width] = count.to_bytes(
                        width, "little", signed=True
                    )

            for i in range(4 * sample):
                write(i, 0, -0.7 if k % 2 else 0.65)
            write(5 * sample, 0, 0.7)  # Within one switch bounce, never a new press.
            offset = 20 * rate // 1000
            if k > 95 or (mode == "slow" and k == 95):
                offset += k - 94
            elif k < 95:
                offset = (k % 10 + 5) * rate // 1000
            expected.append((rate // 10 + (k - 1) * stride, offset))

            def sweep(at, ch):
                for idx in range(math.ceil(rate * 0.024)):
                    t = idx / rate
                    if rate == 48000:
                        x = cue[idx][0] / 32768
                    else:
                        # Independent analytic test at two other capture clocks.
                        phase = math.tau * (650 * t + 52000 * t * t)
                        window = (
                            1
                            if t < 0.020
                            else math.cos(125 * math.pi * (t - 0.020)) ** 2
                        )
                        x = math.cos(phase) * window * 0.06
                    write(at + idx, ch, x if k % 2 else -0.5 * x)

            if mode != "bad" or k not in (3, 19):
                sweep(offset, 1)
            if mode == "bad":
                if k == 9:
                    sweep(offset + 45 * sample, 1)
                if k == 19:
                    write(offset, 1, 0.45)  # A spike alone is not the probe.
                if k == 22:
                    sweep(offset, channels - 1)
                if k == 42:
                    write(offset + 2, 1, 1.0)
                if k == 81:
                    write(275 * sample, 1, 0.6)
                if k == 95:
                    sweep(offset + 5 * sample, 1)
            w.write(samples)
    assert path.stat().st_size == 44 + length
    before = sha(path)
    result = path.with_suffix(".csv")
    expected_code = {"short": 1, "ok": 0, "slow": 2, "bad": 2}[mode]
    text = run(expected_code, path, result)
    assert sha(path) == before
    if mode == "short":
        assert not result.exists() and "99 complete contacts" in text
        return {"rate": rate, "truncatedRejected": True}
    with result.open(encoding="ascii") as f:
        rows = list(csv.DictReader(f))
    assert len(rows) == 100
    for i, (r, (f, dt)) in enumerate(zip(rows, expected), start=1):
        assert int(r["press"]) == i and int(r["sample_rate"]) == rate
        assert int(r["trigger_frame"]) == f
        if mode != "bad":
            assert r["issues"] == "" and r["missed_kick"] == "no"
            assert int(r["first_headphone_frame"]) == f + dt
            assert abs(float(r["elapsed_ms"]) - dt * 1000 / rate) < 1e-6
    issues = {int(r["press"]): r["issues"] for r in rows if r["issues"]}
    if mode == "bad":
        assert set(issues) == {3, 9, 19, 22, 42, 81, 95}, issues
        assert "missing" in issues[3] and "extra" in issues[9]
        assert "wrong" in issues[19] and "master" in issues[22]
        assert "clipped" in issues[42] and "between" in issues[81]
        assert "overlap" in issues[95]
    else:
        assert ("95/100" if mode == "ok" else "94/100") in text
        assert "press 100" in text
    original = sha(result)
    run(1, path, result)
    assert original == sha(result)
    return {
        "rate": rate,
        "channels": channels,
        "bits": 8 * width,
        "fixture": mode,
        "status": expected_code,
        "issues": issues,
        "maxExpectedMs": 1000 * expected[-1][1] / rate,
        "summary": text.splitlines()[-4:],
        "inputIntact": True,
    }


trials = [
    capture(48000, 2, 2, "ok"),
    capture(44100, 3, 3, "ok"),
    capture(96000, 4, 4, "ok"),
    capture(48000, 2, 2, "slow"),
    capture(48000, 4, 4, "bad"),
    capture(48000, 2, 2, "short"),
]
run(1, tone, root / "bad.csv", "NaN")
assert not (root / "bad.csv").exists()
report = {
    "simulated": True,
    "physical": None,
    "executable": sha(app),
    "tone": initial,
    "tested": trials,
    "rejectsOverwrite": True,
}
(root / "meter.json").write_text(json.dumps(report, indent=2), encoding="ascii")
print(
    "PASS independently generated timing and fault cases", [t["rate"] for t in trials]
)
