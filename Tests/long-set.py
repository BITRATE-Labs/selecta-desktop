"""Real Windows endurance with a fresh per-person profile and no external audio."""

from release_path import APP_PATH
import argparse
import hashlib
import sys
import json
from pathlib import Path
import subprocess
import time

from action_clock import difference
from demo_folders import split_crate
from set_fault import save_faults
from set_load import sample_load

args = argparse.ArgumentParser()
args.add_argument("run", type=Path)
args.add_argument("app", type=Path, nargs="?", default=Path(APP_PATH))
args.add_argument("--solo", action="store_true")
args.add_argument("--room", action="store_true")
args.add_argument("--pilot", action="store_true")
args.add_argument("--beats", action="store_true")
args.add_argument("--recovery", action="store_true")
buffer = args.add_mutually_exclusive_group()
buffer.add_argument("--short-buffer", action="store_true")
buffer.add_argument("--extra-buffer", action="store_true")
args.add_argument("--analyze-only", action="store_true")
cfg = args.parse_args()
root = cfg.run.resolve()
app = cfg.app.resolve(strict=True)
exe = app / "Selecta.exe"
roles = ["solo"] if cfg.solo else ["host", "friend"]
assert not (cfg.solo and cfg.room)
scenario = ("setroom" if cfg.room else "set") + ("pilot-" if cfg.pilot else "20-")
if cfg.beats:
    assert cfg.solo or cfg.room
    scenario += "beat-"
if cfg.recovery:
    assert cfg.room and cfg.pilot and cfg.beats
    scenario += "recovery-"
if cfg.short_buffer or cfg.extra_buffer:
    assert cfg.room and not cfg.beats, "Use custom buffers with direct room controls"
    scenario += "short-" if cfg.short_buffer else "extra-"
expected_ms = 12 if cfg.short_buffer else 40 if cfg.extra_buffer else 20
print("Start", scenario, roles, root, flush=True)
if not cfg.analyze_only:
    root.mkdir(exist_ok=False, parents=True)
    if sys.platform == "win32":
        subprocess.run(
            ["compact.exe", "/C", "/Q", str(root)],
            stdout=subprocess.DEVNULL,
            check=True,
        )
    start = time.monotonic()
    stamp = {
        "exe_sha256": hashlib.sha256(exe.read_bytes()).hexdigest(),
        "clock_sha256": hashlib.sha256((app / "SelectaClock.exe").read_bytes()).hexdigest()
        if cfg.room
        else None,
        "scenario": scenario,
        "actors": roles,
        "pids": {},
        "start": time.time(),
    }
    with sample_load(root, start):
        children = {}
        try:
            for role in roles:
                directory = app
                if cfg.room:
                    directory = split_crate(app, root / ("app-" + role), role)
                children[role] = subprocess.Popen(
                    [
                        str(directory / "Selecta.exe"),
                        "--lab",
                        str(root / role),
                        scenario + role,
                    ],
                    cwd=directory,
                )
                stamp["pids"][role] = children[role].pid
            (root / "desktop.json").write_text(
                json.dumps(stamp, indent=2), encoding="utf8"
            )
            for role, p in children.items():
                code = p.wait(
                    timeout=max(
                        2, (170 if cfg.pilot else 1310) - (time.monotonic() - start)
                    )
                )
                if code:
                    raise RuntimeError(f"{role} exited with code {code}")
        finally:
            for p in children.values():
                if p.poll() is None:
                    p.terminate()
                    p.wait(timeout=10)
            stamp["elapsed_s"] = time.monotonic() - start
            (root / "desktop.json").write_text(
                json.dumps(stamp, indent=2), encoding="utf8"
            )

cases = {}
for role in roles:
    report = root / role / (scenario + role + ".json")
    case = json.loads(report.read_text(encoding="utf8"))
    print(
        role,
        {k: v for k, v in case.items() if k not in ["text", "initial"]},
        flush=True,
    )
    cases[role] = case
flags = [
    "--" + name.replace("_", "-")
    for name in (
        "room",
        "solo",
        "pilot",
        "beats",
        "short_buffer",
        "extra_buffer",
        "recovery",
    )
    if getattr(cfg, name)
]
save_faults(root, app, flags, cases)
for role, case in cases.items():
    assert case.get("ok"), (role, case.get("error"))
    assert case["role"] == role
    assert case.get("onBeat", False) is cfg.beats
    if cfg.room:
        assert case["bufferMs"] == expected_ms
    assert case["actor"] == (
        ("dj-1" if role == "host" else "dj-2") if cfg.room else role
    )
    if cfg.room:
        assert len(case["local"]) == 2 and not set(cases["host"]["local"]) & set(
            cases["friend"]["local"]
        )
        assert case["sent"] > 0 and case["received"] > 0 and not case["unprepared"]
    take = root / role / "Takes" / case["take"]
    queue = json.loads((take / "writer.json").read_text(encoding="utf8"))
    assert queue["frames"] == case["frames"]
    assert case["stallMs"] == 15000 and case["stallBar"] == (18 if cfg.pilot else 754)
    assert (
        case["backlogVisible"] and case["drained"] and case["pendingFrames"] > 8 * 48000
    )
    assert queue["peak_pending_frames"] >= 14 * 48000
    assert queue["peak_notes"] < queue["note_limit"]
    assert not (take / "incomplete.json").exists(), "Take was incomplete"
    subprocess.run(
        [
            "node",
            "Tests/rotation.mjs",
            str(app / "Crate"),
            str(take),
            role,
            str(case["bars"]),
            "beat" if cfg.beats else "manual",
        ],
        check=True,
    )
    subprocess.run(
        [
            "target/release/replay-check.exe",
            str(app / "Crate"),
            str(take),
            str(take / "replayed.json"),
        ],
        check=True,
    )
if not cfg.solo:
    timing = difference(root, scenario)
    assert not timing["differences"], (
        "Host and friend timing differ, see action-clock.json"
    )
for role, case in cases.items():
    assert not case["missed"] and not case["late"], (role, "clock or connection fault")
    if cfg.room and not (cfg.recovery and role == "host"):
        assert not case["holds"] and not case["held"], (role, "starved output")
if cfg.recovery:
    from set_recovery import verify_recordings

    verify_recordings(root, cases, timing)
if not cfg.solo and not cfg.pilot:
    summary = subprocess.check_output(["node", "Tests/aligned-masters.mjs", str(root)])
    (root / "aligned.json").write_bytes(summary)
    print("Shared stereo frames", json.loads(summary)["comparedFrames"])
print("PASS desktop set", scenario, roles, flush=True)
