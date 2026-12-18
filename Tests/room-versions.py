"""Exercise both clock directions between two local Windows packages.

Use two builds supporting the same audio generation (now 2.4). The 2.0 through 2.3
exercise is historical. Those builds cannot render the current Key Lock.
Only generated files and new profiles under the selected run directory.
"""

import json
from pathlib import Path
import runpy
import sys
from room_lab import digest, run_desktops, same_audio


def verify(root, prior, current):
    clock = runpy.run_path(str(Path(__file__).with_name("clock-rates.py")))
    apps = [prior, current]
    names = ["host", "friend"]
    hashes = {
        version: {
            key: digest((app / key).read_bytes())
            for key in ("Selecta.exe", "SelectaClock.exe")
        }
        for version, app in zip(("prior", "current"), apps, strict=True)
    }
    for key in hashes["current"]:
        assert hashes["prior"][key] != hashes["current"][key]
    root.mkdir(parents=True, exist_ok=False)
    report = {"binaries": hashes, "buffer_ms": 20, "delay_ms": [13, 47]}
    for index, case in enumerate(("prior_leads", "current_leads")):
        test = ("rates-44", "rates-48")[index]
        desks = {"host": apps[index], "friend": apps[1 - index]}
        folder = root / case
        ids = [clock["source"](folder / name, side) for side, name in enumerate(names)]
        notes = run_desktops(folder, desks, names, test, {}, timeout=110)
        metrics = {}
        recordings = {}
        for side, name in enumerate(names):
            note = notes[name]
            assert note["edit"] == ids[side] and note["edits"] == ids
            metrics[name], recordings[name] = clock["inspect"](folder / name, note, side)
        for key in ("start_frames", "entry_frame", "stop_frame", "beats"):
            assert metrics["host"][key] == metrics["friend"][key]
        assert {m["rate"] for m in metrics.values()} == {44100, 48000}
        metrics["identical"] = same_audio(recordings)
        assert metrics["identical"]["frames"] > 8 * 48000
        report[case] = metrics
        print(case, metrics["identical"], flush=True)
    (root / "compatibility.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf8"
    )


if __name__ == "__main__":
    verify(Path(sys.argv[1]).resolve(), *(Path(p).resolve(strict=True) for p in sys.argv[2:]))
