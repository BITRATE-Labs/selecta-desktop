"""Explicit hosted Windows smoke test. Only fresh generated files cross the network."""

from array import array
import json
import math
from pathlib import Path
import subprocess
import sys
from room_lab import digest, pcm, read, run_desktops, same_audio, source


def chord_levels(samples):
    # Let the channel settle, then measure one full second of the live passage.
    assert len(samples) >= 72000
    segment = samples[12000:60000]

    def amplitude(hz):
        omega = math.tau * hz / 48000
        x = sum(s * math.cos(omega * i) for i, s in enumerate(segment))
        y = sum(s * math.sin(omega * i) for i, s in enumerate(segment))
        return 2 * math.hypot(x, y) / len(segment)

    notes = [1002, 1028, 1056]
    held = [amplitude(hz) for hz in notes]
    shifted = [amplitude(hz * 174 / 164) for hz in notes]
    assert 0.27 < min(held) / max(held) < 0.55, held
    assert max(shifted) < 0.15 * min(held), (held, shifted)
    return {"hz": notes, "held": held, "shifted": shifted}


def inspect(profile, r, side):
    assert r["starts"] == [1, 1] and r["playing"] == [True, True]
    assert r["cues"] == [side == 0, side == 1, False, False]
    assert r["received"] > 0
    assert r["misses"] == 0 and r["late"] == 0 and r["duringPlay"] == 0, r
    folder = profile / "Takes" / r["take"]
    assert not (folder / "output-holds.json").exists(), "Physical-output hold"
    master = pcm(folder / "master.wav")
    origin = read(folder / "room.json")["origin"]
    moves = [json.loads(s) for s in (folder / "moves.jsonl").read_text().splitlines()]

    def event(i, action):
        hits = [m["at"] for m in moves if m["change"]["op"] == action and m["change"]["side"] == i
                and (action != "fader" or m["change"]["value"] == 1)]
        assert len(hits) == 1, (action, hits)
        return hits[0]

    a, b, opened = event(0, "play"), event(1, "play"), event(1, "fader")
    assert a < b < opened < r["switch"] - origin
    raw = array("f", master)
    for i, start in enumerate([a, opened]):
        stop = event(i, "pause")
        channel = raw[i::2]
        assert not any(channel[:start]), "Headphone cue reached the master"
        assert abs(channel[start]) > 0.001, "First sample missing"
        assert not any(channel[stop:]), "Drift after pause"
        for j in range(start, stop - 480, 480):
            assert max(map(abs, channel[j:j+480])) > 0.01, ("Dropout", i, j)
        # Verify the pilot pitch from crossings in the independently captured WAV.
        # Each synthetic mix uses a different carrier and source sample rate.
        hz = [498, 1002][i]
        crossings = sum(channel[j] <= 0 < channel[j + 1] for j in range(start, stop-1))
        assert abs(crossings - (stop - start) * hz / 48000) < 2, (hz, crossings)
    deck = next(m for m in moves if m["at"] == b and m["change"]["op"] == "play")["board"]["decks"][1]
    assert deck["lock"] and abs(1 + deck["pitch"] / 100 - 174 / 164) < 1e-6
    levels = chord_levels(raw[1::2][opened:event(1, "pause")])
    return (origin, master), [n + origin for n in (a, b, opened)], levels


def run(root, app):
    root.mkdir(parents=True, exist_ok=False)
    roles = ["one", "two"]
    ids = [source(root / who, i, chord=i == 1) for i, who in enumerate(roles)]
    images = {"create": "one", "join": "two", "together": "one", "handoff": "two"}
    try:
        results = run_desktops(root, app, roles, "internet", images, timeout=85)
    finally:
        (root / "handover.tmp").unlink(missing_ok=True)
    assert results["one"]["copied"] and results["two"]["refused"]
    verify(root, app, roles, results, ids)


def verify(root, app, roles, results, ids):
    waves, moves, levels = {}, {}, {}
    for side, who in enumerate(roles):
        report = results[who]
        assert report["edits"] == [results[k]["edit"] for k in roles]
        assert ids[side] == digest((root / who / "Input/Calibrate.wav").read_bytes())
        waves[who], moves[who], levels[who] = inspect(root / who, report, side)
    assert ids[0] != ids[1] and moves["one"] == moves["two"]
    assert results["one"]["switch"] == results["two"]["switch"]
    apps = app if isinstance(app, dict) else dict.fromkeys(roles, app)
    proof = {
        "executable": digest((apps["one"] / "Selecta.exe").read_bytes()),
        "friend_executable": digest((apps["two"] / "Selecta.exe").read_bytes()),
        "worker": "selecta-rooms",
        "copied_code": results["one"]["copied"],
        "kept_local_deck_on_refusal": results["two"].get("refused"),
        "synthetic_sources": ids,
        "sample_rates": [44100, 48000],
        "actions": moves["one"],
        "key_lock": levels,
        "handoff": results["one"]["switch"],
        "rejoins": results["two"]["reconnects"],
        "connection_history": [results[k].get("connectionHistory") for k in roles],
        "matches": same_audio(waves),
        "received": [results[k]["received"] for k in roles],
        "holds_during_play": [results[k]["duringPlay"] for k in roles],
    }
    if "--replay" in sys.argv[3:]:
        # Put only these two generated local originals beside the offline verifier.
        # The replay engine never receives the WAV used for comparison.
        edits = [read(root / who / "collection.json")["entries"][0] for who in roles]
        assert [item["id"] for item in edits] == ids
        (root / "crate.json").write_text(json.dumps(edits), encoding="utf8")
        proof["replay"] = {}
        for who in roles:
            target = root / f"replay-{who}.json"
            recording = root / who / "Takes" / results[who]["take"]
            subprocess.run(["target/release/replay-check.exe", root, recording, target], check=True)
            checked = read(target)
            assert checked["interior_effect_seeks"] > 0
            proof["replay"][who] = checked
    print(json.dumps(proof))
    returns = [results[k]["reconnects"] for k in roles]
    if returns != [0, 1]:
        (root / "extra-reconnect.json").write_text(json.dumps(proof, indent=2), encoding="utf8")
        raise AssertionError(f"Unexpected reconnect count {returns}, expected one guest return")
    (root / "proof.json").write_text(json.dumps(proof, indent=2), encoding="utf8")


if __name__ == "__main__":
    root, app = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
    if "--friend-app" in sys.argv[3:]:
        app = {"one": app, "two": Path(sys.argv[sys.argv.index("--friend-app") + 1]).resolve(strict=True)}
    if "--inspect" in sys.argv[3:]:
        names = ["one", "two"]
        reports = {n: read(root / n / f"internet-{n}.json") for n in names}
        edits = [digest((root / n / "Input/Calibrate.wav").read_bytes()) for n in names]
        verify(root, app, names, reports, edits)
    else:
        run(root, app)
