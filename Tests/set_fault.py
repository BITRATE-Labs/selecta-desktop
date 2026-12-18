"""Keep useful timings when an endurance client stops before its final report."""

import json
import math
from pathlib import Path
import subprocess


def read(path):
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else None


def inspect_case(folder, case):
    result = {
        "error": case.get("error"),
        "fault": case.get("fault"),
        "missed": case.get("missed"),
        "late": case.get("late"),
        "holds": [],
    }
    # An isolated run starts empty. A recording may already have closed when
    # the next UI observation reports that Record has stopped.
    takes = list((folder / "Takes").glob("*/take.json"))
    if len(takes) != 1:
        result["closed_recordings"] = len(takes)
        return result
    take = takes[0].parent
    frames = read(takes[0])["frames"]
    zero = case.get("zero")
    moves = take / "moves.jsonl"
    plays = []
    if moves.is_file():
        with moves.open(encoding="utf-8") as events:
            plays = [
                event for event in map(json.loads, events)
                if event.get("change", {}).get("op") == "play"
            ]
    if plays:
        zero = plays[0]["at"]

    def position(frame):
        if zero is None:
            return {"frame": frame}
        elapsed = (frame - zero) * 174 / (60 * 48000)
        return {
            "frame": frame,
            "beat_since_first_play": round(elapsed, 5),
            "bar": math.floor(elapsed / 4) + 1,
            "beat_in_bar": math.floor(elapsed) % 4 + 1,
        }

    # Two clients can agree on an unintended beat without a clock fault.
    # Report what the pressing window observed. The independent start-lines
    # check still judges exact placement against the playing master's grid.
    slips = []
    if case.get("onBeat") and plays:
        used = set()
        for probe in case.get("startButtons", []):
            deck, bar = probe["deck"], probe["bar"]
            target = zero + round(4 * bar * 60 * 48000 / 174)
            candidates = (
                (i, event) for i, event in enumerate(plays)
                if i not in used and event["change"]["side"] + 1 == deck
                and event["at"] >= probe["observedFrame"]
            )
            match = next(candidates, None)
            if match is None:
                slips.append(dict(probe, targetFrame=target, actualFrame=None))
                continue
            i, play = match
            used.add(i)
            delta = play["at"] - target
            beats = round(delta * 174 / (60 * 48000))
            if beats:
                slips.append(dict(probe, targetFrame=target, actualFrame=play["at"],
                                  differenceFrames=delta, differenceBeats=beats))
    if slips:
        result["launches_off_target"] = slips

    result["first_play"] = zero
    result["recording_end"] = position(frames)
    result["writer_incomplete"] = (take / "incomplete.json").exists()
    result["recovered"] = [
        dict(position(frame), frames=count, ms=count / 48)
        for frame, count in read(take / "output-recovery.json") or []
    ]
    for frame, count in read(take / "output-holds.json") or []:
        result["holds"].append(dict(position(frame), frames=count, ms=count / 48))
    if not result[
        "fault"
    ] and "Your recording ended at the last verified frame" in case.get("text", ""):
        result["recording_stop"] = "connection interrupted, original trigger unknown"
    return result


def save_faults(root, app, flags, cases):
    clients = {role: inspect_case(root / role, case) for role, case in cases.items()}
    if all(
        c.get("ok")
        and not any(c.get(k) for k in ("missed", "late", "held", "holds", "fault"))
        and not clients[role].get("launches_off_target")
        for role, c in cases.items()
    ):
        return
    relative = Path(app)
    if relative.is_relative_to(Path.cwd()):
        relative = relative.relative_to(Path.cwd())
    args = [
        "python",
        "-B",
        "Tests/long-set.py",
        "work/" + root.name + "-rerun",
        str(relative),
        *flags,
    ]
    report = {
        "rerun": subprocess.list2cmdline(args),
        "timing": "Local recording frames at 48000 Hz. Bar 1 beat 1 starts at the first Play. Test targets count bars from zero.",
        "clients": clients,
    }
    (root / "faults.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )
    print(
        "Saved local positions and repeat command in", root / "faults.json", flush=True
    )
