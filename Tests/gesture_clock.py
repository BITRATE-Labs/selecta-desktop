"""Compare the timing of real desktop button presses across independent local clocks."""

from release_path import APP_PATH, app_argument
import json
from pathlib import Path
import sys
from action_clock import difference


def diagnose(
    folder: Path,
    first_recorder: str,
    beat: bool,
    controller: bool = False,
    room: bool = False,
    app: Path = Path(APP_PATH),
):
    scenario = (
        ("duet-" if first_recorder == "host" else "flip-")
        + ("room-" if room else "")
        + ("beat-" if beat else "")
    )
    if controller:
        scenario += "flx10-"
    reports = {
        role: json.loads(
            (folder / role / (scenario + role + ".json")).read_text(encoding="utf8")
        )
        for role in ("host", "friend")
    }
    for report in reports.values():
        assert report.get("ok"), report.get("error")
    result = difference(folder, scenario)
    output = {
        "firstRecorder": first_recorder,
        "disjoint_collections": room,
        "quantized": beat,
        "input": "simulated FLX10 MIDI" if controller else "keyboard and mouse",
        "delay_ms": {"host": 13, "friend": 47},
        "offsets": result["differences"],
        "misses": [],
        "target": "exact sample" if beat else "nearest beat",
        "worst_absolute_ms": 0.0,
        "buttons": {},
        "rerun": f"python Tests/live-pair.py work/rerun-{folder.parent.name} {app_argument(app)}"
        + (" --room" if room else "")
        + (" --beats" if beat else " --flx10" if controller else ""),
    }
    for role, case in reports.items():
        take = folder / role / "Takes" / case["take"]
        rows = [
            json.loads(s)
            for s in (take / "moves.jsonl").read_text(encoding="utf8").splitlines()
        ]
        first = next(
            row["at"]
            for row in rows
            if row["change"]["op"] == "play" and row["change"]["side"] == 0
        )
        fader = iter((32, 40, 44))
        points = []
        for ev in rows:
            op = ev["change"]["op"]
            side = ev["change"]["side"]
            if op == "fader":
                bar = next(fader)
            elif op == "low":
                bar = 32
            elif op == "pause":
                bar = 48 if side else 50
            elif op == "play":
                bar = 16 if side else 0
            else:
                continue
            frame = first + round(bar * 48000 * 240 / 174)
            error = ev["at"] - frame
            point = {
                "who": ev["who"],
                "deck": side + 1,
                "op": op,
                "bar": bar,
                "beat": bar * 4,
                "expected_frame": frame,
                "actual_frame": ev["at"],
                "offset_ms": error / 48,
                "offset_beats": error * 174 / (60 * 48000),
            }
            points.append(point)
            output["worst_absolute_ms"] = max(
                output["worst_absolute_ms"], abs(point["offset_ms"])
            )
            # Two outputs can agree about a mistake. Compare each movement to the
            # intended beat too. The optional grid has a stricter, sample-exact test.
            if (beat and error) or abs(point["offset_beats"]) >= 0.5:
                output["misses"].append({"output": role, **point})
        for deck, op, bar in (
            (1, "play", 0),
            (2, "play", 16),
            (1, "low", 32),
            (2, "low", 32),
            (2, "fader", 32),
            (2, "fader", 40),
            (2, "fader", 44),
            (2, "pause", 48),
            (1, "pause", 50),
        ):
            count = sum(
                (p["deck"], p["op"], p["bar"]) == (deck, op, bar) for p in points
            )
            if count != 1:
                output["misses"].append(
                    {
                        "output": role,
                        "deck": deck,
                        "op": op,
                        "bar": bar,
                        "beat": bar * 4,
                        "expected_frame": first + round(bar * 48000 * 240 / 174),
                        "event_count": count,
                    }
                )
        output["buttons"][role] = {
            "applied": points,
            "presses": case.get("probes", case.get("timings")),
            "late": case.get("late"),
            "mmcss": case.get("scheduling"),
        }
    (folder / "gesture-clock.json").write_text(
        json.dumps(output, indent=2), encoding="utf8"
    )
    return output


if __name__ == "__main__":
    root = Path(sys.argv[1])
    answer = diagnose(
        root,
        root.name,
        "--beats" in sys.argv,
        "--flx10" in sys.argv,
        "--room" in sys.argv,
    )
    print(json.dumps(answer["misses"]), flush=True)
    if answer["misses"] or answer["offsets"]:
        sys.exit(1)
