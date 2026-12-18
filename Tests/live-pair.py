"""Unscheduled doubles in two real Windows app instances. Each keeps its own clock."""

from release_path import APP_PATH
import subprocess
import json
import sys
from pathlib import Path
import time
from gesture_clock import diagnose
from demo_folders import split_crate
import hashlib

app = (
    Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH)
    / "Selecta.exe"
).resolve(strict=True)
root = Path(sys.argv[1]).resolve()
root.mkdir(parents=True, exist_ok=False)
beat_mode = "--beats" in sys.argv[3:]
controller = "--flx10" in sys.argv[3:]
room = "--room" in sys.argv[3:]
folders = {
    r: split_crate(app.parent, root / ("app-" + r), r) if room else app.parent
    for r in ("host", "friend")
}
edits = [
    e["id"]
    for e in json.loads(
        (app.parent / "Crate" / "crate.json").read_text(encoding="utf8")
    )
]
assert not (beat_mode and controller), (
    "The controller trial uses direct physical faders"
)
for first_recorder in ("host", "friend"):
    run = root / first_recorder
    run.mkdir()
    procs = []
    started = time.monotonic()
    try:
        for role in ("host", "friend"):
            mode = (
                ("duet-" if first_recorder == "host" else "flip-")
                + ("room-" if room else "")
                + ("beat-" if beat_mode else "flx10-" if controller else "")
                + role
            )
            proc = subprocess.Popen(
                [str(folders[role] / app.name), "--lab", str(run / role), mode],
                cwd=folders[role],
            )
            procs.append((role, mode, proc))
        for role, mode, proc in procs:
            rc = proc.wait(timeout=max(1, 135 - (time.monotonic() - started)))
            if rc:
                raise RuntimeError(f"{role} exited {rc}")
    finally:
        for _, _, proc in procs:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)
    clock = diagnose(run, first_recorder, beat_mode, controller, room, app.parent)
    waves = []
    starts = {}
    for role, mode, proc in procs:
        report = json.loads((run / role / (mode + ".json")).read_text(encoding="utf8"))
        print(
            role,
            {k: v for k, v in report.items() if k not in ("initial", "text")},
            flush=True,
        )
        actor = ("dj-1" if role == "host" else "dj-2") if room else role
        assert report.get("ok") and report["actor"] == actor
        assert report["firstRecorder"] == first_recorder
        starts[role] = report["recorderStarted"]
        assert report["snapButtons"] is beat_mode
        assert report["starts"] == [1, 1] and report["missed"] == 0
        if controller:
            assert len(report["hardware"]) == (3 if role == "host" else 6)
        folder = run / role / "Takes" / report["take"]
        if room:
            assert (
                report["local"] == edits[int(role == "friend") :: 2]
                and report["selected"] == edits[:2]
            )
            assert report["received"] and report["sent"] and not report["misses"]
            assert (
                not report["duringPlay"] and not (folder / "output-holds.json").exists()
            ), report["waits"]
            origin = json.loads((folder / "room.json").read_text(encoding="utf8"))[
                "origin"
            ]
            audio = (folder / "master.wav").read_bytes()
            assert audio[60:64] == b"data"
            waves.append((origin, audio[68:]))
        subprocess.run(
            [
                "node",
                "Tests/listen.mjs",
                str(app.parent / "Crate"),
                str(folder),
                role,
                first_recorder,
                "beat" if beat_mode else "manual",
                "room" if room else "matching",
            ],
            check=True,
        )
        subprocess.run(
            [
                "target/release/replay-check.exe",
                str(app.parent / "Crate"),
                str(folder),
                str(folder / "replayed.json"),
            ],
            check=True,
        )
        assert report["late"] == 0, "late room event"
    assert (
        min(starts, key=starts.get) == first_recorder and len(set(starts.values())) == 2
    ), starts
    if room:
        assert ("host" if waves[0][0] < waves[1][0] else "friend") == first_recorder
        lo = max(o for o, _ in waves)
        hi = min(o + len(w) // 8 for o, w in waves)
        assert hi - lo > 69 * 48000
        x, y = [w[(lo - o) * 8 : (hi - o) * 8] for o, w in waves]
        if x != y:
            at = lo + next(i for i, (a, b) in enumerate(zip(x, y)) if a != b) // 8
            raise AssertionError(f"Masters first differ at room frame {at}")
        result = {
            "firstRecorder": first_recorder,
            "origin": lo,
            "frames": hi - lo,
            "sha256": hashlib.sha256(x).hexdigest(),
            "matching_stereo": True,
        }
        (run / "aligned.json").write_text(json.dumps(result, indent=2))
    assert not clock["offsets"], "Applied controls differ between outputs"
    assert not clock["misses"], (
        "A gesture missed its intended beat. See gesture-clock.json"
    )
    print(
        "PASS",
        first_recorder,
        "recorded first. Elapsed",
        round(time.monotonic() - started, 3),
        "s",
        flush=True,
    )
