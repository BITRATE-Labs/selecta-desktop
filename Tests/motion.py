"""Record worker and WebView clocks in the packaged app. No physical output is opened."""

from release_path import APP_PATH
import json
from pathlib import Path
import subprocess
import sys
from room_lab import run_desktops, read, digest, pcm


def pct(xs, q):
    data = sorted(xs)
    assert data, "No frame timings"
    return round(data[min(len(data) - 1, int(q * len(data)))], 3)


def cadence(stamps):
    gaps = [b - a for a, b in zip(stamps, stamps[1:])]
    return dict(
        count=len(stamps),
        hz=round(1000 * len(gaps) / (stamps[-1] - stamps[0]), 1),
        median_ms=pct(gaps, 0.5),
        p95_ms=pct(gaps, 0.95),
        max_ms=pct(gaps, 1),
    )


def check_replay(replay):
    assert replay["worst_absolute_sample_difference"] == 0
    # This score jumps on C and D. Counts for E through H are reported in
    # entry_jumps, outside the four-deck score.
    jumps = replay["entry_jumps_ABCD"]
    all_jumps = replay["entry_jumps"]
    assert len(all_jumps) == 8 and len(jumps) == 4 and jumps == all_jumps[:4]
    assert jumps[2] >= 3, "Missing jumps on C"
    assert jumps[3] >= 3, "Missing jumps on D"


def inspect(folder, app):
    r = read(folder / "one/motion-one.json")
    assert r["ok"] and r["looped"] and r["stop"][0] == r["stop"][1]
    summary = {}
    for phase, (a, b) in r["phases"].items():
        waves = [p for p in r["frames"] if a <= p[0] <= b and p[1] > 0]
        screen = [t for t in r["screen"] if a <= t <= b]
        drift = [
            abs((y[2] - x[2]) / 48 - (y[0] - x[0])) for x, y in zip(waves, waves[1:])
        ]
        layouts = [t[3] for t in r["commits"] if a <= t[0] <= b]
        summary[phase] = dict(
            layout_median_ms=pct(layouts, 0.50),
            layout_p95_ms=pct(layouts, 0.95),
            desk_updates=sum(1 for t in r.get("renders", []) if a <= t <= b),
            tasks_over_50ms=sum(1 for t, _ in r.get("tasks", []) if a <= t <= b),
            worker=cadence([p[0] for p in waves]),
            window=cadence(screen),
            motion_error_p95_ms=pct(drift, 0.95),
            paint_p95_ms=pct([p[3] for p in waves], 0.95),
        )
        print(phase, summary[phase], flush=True)
    stalls = [
        sum(1 for t, painted, *_ in r["frames"] if a < t < b and painted == 4)
        for a, b in r["stalls"]
    ]
    print("4 lanes drawn inside 96 ms UI stalls", stalls)
    take = folder / "one/Takes" / r["take"]
    wav = pcm(take / "master.wav")
    info = read(take / "take.json")
    assert len(wav) == info["frames"] * 8 and info["replay"] and info["wav"]
    check = take / "replayed.json"
    subprocess.run(
        [
            Path("target/release/replay-check.exe").resolve(strict=True),
            app / "Crate",
            take,
            check,
        ],
        check=True,
    )
    blocks = r["blocks"]
    assert len(blocks) > 1600 and all(
        y[0] - x[0] == 240 for x, y in zip(blocks, blocks[1:])
    )
    cost = [(end - start) / 1000 for _, start, end in blocks]
    gaps = [(b[1] - a[1]) / 1000 for a, b in zip(blocks, blocks[1:])]
    render = dict(
        blocks=len(blocks),
        frames_per_block=240,
        period_ms=5,
        work_ms_p95=pct(cost, 0.95),
        work_ms_p99=pct(cost, 0.99),
        work_ms_max=pct(cost, 1),
        work_over_period=sum(ms >= 5 for ms in cost),
        interval_ms_p99=pct(gaps, 0.99),
        interval_ms_max=pct(gaps, 1),
        interval_over_two_periods=sum(ms >= 10 for ms in gaps),
    )
    print("Virtual output", render)
    changes = r["replacements"]
    assert len(changes) == 4 and len({row["id"] for row in changes}) == 4
    assert all(0 < row["bytes"] <= 256000 and row["bytes"] % 4 == 0 for row in changes)
    replay = read(check)
    check_replay(replay)
    assert r["late"] == 0, "Late deck change"
    report = dict(
        render=render,
        replacements=changes,
        exe=digest((app / "Selecta.exe").read_bytes()),
        cases=summary,
        draws_during_window_stall=stalls,
        native_queries_p95_ms=pct([b - a for a, b, _ in r["replies"]], 0.95),
        fader_ack_p95_ms=pct([b - a for a, b in r["writes"]], 0.95),
        audio_frames=info["frames"],
        audio_digest=digest(wav),
        simulated_audio=True,
        measured="Worker draw submissions and WebView callbacks. No physical display or DAC measurement.",
    )
    if r.get("browser"):
        browser = r["browser"]
        times = browser["times"]
        assert (
            len(times) == 24 and browser["records"] == 18539 and browser["lists"] == 581
        )
        report["browser"] = {
            "records": browser["records"],
            "playlists": browser["lists"],
            "openMs": round(browser["renderMs"], 2),
            "filter_to_two_frames_ms_p95": pct(times, 0.95),
            "filter_to_two_frames_ms_max": pct(times, 1),
            "sort_ms": [round(x, 2) for x in browser.get("sorts", [])],
        }
        report["webgl"] = r["graphics"]
        assert report["webgl"]["draws"] >= 45
        print("Library and graphics", report["browser"], report["webgl"])
    (folder / "motion.json").write_text(json.dumps(report, indent=2) + "\n")
    print(
        "p95 native query",
        report["native_queries_p95_ms"],
        "fader",
        report["fader_ack_p95_ms"],
    )
    assert all(n > 0 for n in stalls)
    assert render["work_ms_p99"] < 2.5, ("render workload", render)
    for case in summary.values():
        assert case["layout_median_ms"] < 8, ("check desktop reflow", case)
        assert case["motion_error_p95_ms"] < 3
        assert case["worker"]["hz"] >= 0.80 * case["window"]["hz"]
    return report


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
        strict=True
    )
    root.mkdir(parents=True, exist_ok=False)
    run_desktops(root, app, ["one"], "motion", {}, timeout=100)
    inspect(root, app)
