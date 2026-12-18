"""Correlate two deliberate receiver interruptions with the saved stereo signal."""

import hashlib
import json
import struct


def verify_recordings(root, cases, timing):
    def recording(role):
        return root / role / "Takes" / cases[role]["take"]

    def load(path):
        return json.loads(path.read_text(encoding="utf-8"))

    def body(role, count):
        with (recording(role) / "master.wav").open("rb") as f:
            header = f.read(68)
            assert header[:4] == b"RIFF" and header[60:64] == b"data"
            assert struct.unpack_from("<HI", header, 22) == (2, 48000)
            assert struct.unpack_from("<HH", header, 32) == (8, 32)
            f.seek(68 + timing[role + "_start"] * 8)
            data = f.read(count * 8)
            assert len(data) == count * 8
            assert all(v != 0 for v in struct.unpack_from("<ff", data))
            return data

    host = recording("host")
    case = cases["host"]
    held = load(host / "output-holds.json")
    recovered = load(host / "output-recovery.json")
    assert not (recording("friend") / "output-holds.json").exists()
    assert not (recording("friend") / "output-recovery.json").exists()
    assert len(held) == case["holds"] == 2, "Expected exactly two deliberate waits"
    assert sum(n for _, n in held) == case["held"] == case["duringPlay"]
    assert sum(n for _, n in recovered) == case["recovered"] <= case["held"]
    events = [
        json.loads(line)
        for line in (host / "moves.jsonl").read_text(encoding="utf-8").splitlines()
    ]
    checks = []
    for i, (at, duration) in enumerate(held):
        delay = case["delay" + str(i)]
        assert delay["ms"] == (185, 245)[i]
        assert delay["at"] <= at < delay["at"] + 4800
        assert 4800 <= duration <= (delay["ms"] + 60) * 48
        credited = sum(n for t, n in recovered if at <= t < at + 24000)
        assert 4800 <= credited <= duration
        # Verify an actual move by the other DJ while this receiver was late.
        cross = [
            move["at"]
            for move in events
            if move.get("change", {}).get("op") == "fader"
            and move["who"] == "dj-2"
            and at <= move["at"] < at + duration
        ]
        assert len(cross) == 1, (at, duration, cross)
        checks.append(
            dict(
                request=delay,
                silenceAt=at,
                deviceWaitFrames=duration,
                mixedAfterWait=credited,
                friendFaderFrame=cross[0],
            )
        )
    assert sum(c["mixedAfterWait"] for c in checks) == case["recovered"]
    count = round(54 * 4 * 60 * 48000 / 174)
    audio = body("host", count)
    other = body("friend", count)
    assert audio == other, "Recorded stereo differs despite aligned controls"
    summary = {
        "scenario": "Two intentional output interruptions, one during a 15 s writer stall",
        "sampleRate": 48000,
        "comparedStereoFrames": count,
        "alignedSha256": hashlib.sha256(audio).hexdigest(),
        "actions": timing["actions"],
        "recovered": checks,
        "liveAudioInterrupted": True,
        "recordingsIdenticalAfterFirstPlay": True,
    }
    (root / "recovery.json").write_text(
        json.dumps(summary, indent=2) + "\n", encoding="utf-8"
    )
    print(
        "Recorder continuity verified across two intentional silences",
        checks,
        flush=True,
    )
