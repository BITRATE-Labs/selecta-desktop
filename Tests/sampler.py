"""Exercise sampler edits, independent PCM reconstruction, restart and a live handoff."""

from release_path import APP_PATH, app_argument
from pathlib import Path
import sys
import json
import subprocess
from room_lab import read, digest, run_desktops, pcm, same_audio
from demo_folders import split_crate

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
    strict=True
)
again = "--analyze-only" in sys.argv[3:]
if not again:
    root.mkdir(parents=True)
    # The oracle compares exact samples, so keep the master neutral.
    neutral = {
        "output": {
            "compressor": False,
            "makeup": 0,
            "headroom": 0,
            "clip": False,
            "rider": False,
        }
    }
    for who in ("one", "host", "friend"):
        (root / who).mkdir()
        (root / who / "decks.json").write_text(json.dumps(neutral))
    run_desktops(root, app, ["one"], "cuts", {"editor": "one", "pads": "one"})
    run_desktops(root, app, ["review"], "cuts", {})
    apps = {j: split_crate(app, root / ("app-" + j), j) for j in ("host", "friend")}
    run_desktops(root, apps, ["host", "friend"], "cuts", {"private-cut": "host"})
results = {
    "exe_sha256": digest((app / "Selecta.exe").read_bytes()),
    "clock_sha256": digest((app / "SelectaClock.exe").read_bytes()),
    "rerun": f"python -B Tests/sampler.py work/another-sampler {app_argument(app)}",
    "delay_ms": [13, 47],
    "measured": {},
}
waves = {}
reports = {}
for who in ("one", "host", "friend"):
    info = read(root / who / ("cuts-" + who + ".json"))
    reports[who] = info
    assert info["ok"] and not info["late"]
    take = root / who / "Takes" / info["take"]
    assert not (take / "output-holds.json").is_file()
    result = json.loads(
        subprocess.check_output(
            [
                "node",
                "Tests/sampler.mjs",
                str(take),
                str(app / "Crate"),
                "solo" if who == "one" else "room",
            ]
        )
    )
    assert (
        info["pad"]["cut"] == result["cut"] and info["pad"]["name"] == "Orchard break"
    )
    results["measured"][who] = result
    subprocess.run(
        [
            "target/release/replay-check.exe",
            str(app / "Crate"),
            str(take),
            str(take / "replayed.json"),
        ],
        check=True,
    )
    assert read(take / "replayed.json")["worst_absolute_sample_difference"] == 0
    if who != "friend":
        assert [z["step"] for z in info["zoom"]] == [64, 16, 4, 1]
    if who != "one":
        meta = read(take / "take.json")
        waves[who] = meta["room_frame"], pcm(take / "master.wav")
        assert result["events"][0] < info["transfer"] < result["events"][1]
        assert info["transfer"] == reports["host"]["transfer"]
        assert info["sent"] if who == "host" else info["received"]
assert not set(reports["host"]["local"]) & set(reports["friend"]["local"])
assert reports["friend"]["pad"]["cut"]["source"] not in reports["friend"]["local"]
assert results["measured"]["host"]["events"] == results["measured"]["friend"]["events"]
results["common_master"] = same_audio(waves)
results["handoff"] = reports["host"]["transfer"]
restart = read(root / "one" / "cuts-review.json")
assert (
    restart["ok"]
    and restart["replay"] == reports["one"]["replay"]
    and restart["readOnly"]
)
assert restart["reviewCut"] == restart["reopened"]["cut"] == reports["one"]["cut"]
assert not (root / "one" / "Takes" / restart["replay"] / "master.wav").exists()
export = root / "one" / "Exports" / (restart["replay"] + ".actions.csv")
assert restart["reviewCut"]["source"] in export.read_text()
results["replay_after_reset"] = restart["reviewCut"]
(root / "results.json").write_text(json.dumps(results, indent=2))
print(json.dumps(results, indent=2))
