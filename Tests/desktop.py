"""Exercise the real shipped UI without a recorder affecting click timing."""

from release_path import APP_PATH
import json
from pathlib import Path
import subprocess
import sys

install = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
    strict=True
)
app = install / "Selecta.exe"
root = Path(sys.argv[1]).resolve()
root.mkdir(parents=True, exist_ok=False)
for scenario in ["controls", "response"]:
    folder = root / scenario
    proc = subprocess.run(
        [str(app), "--lab", str(folder), scenario], cwd=install, timeout=85, check=True
    )
    result = json.loads((folder / (scenario + ".json")).read_text(encoding="utf-8"))
    if result.get("ok") is not True:
        print(json.dumps(result, ensure_ascii=True))
        raise AssertionError("Failed " + scenario)
    if scenario == "response":
        assert len(result["milliseconds"]) == 100
        assert result["peakMaster"] == 0
        assert result["firstSample"][1] > 0
        print(
            "Silent virtual output, %d/100 within 20 ms, worst %.3f ms"
            % (result["within20"], result["worst"])
        )
        info = result["virtualPointer"]
        assert len(info["probes"]) == 105
        lo = max(p["arm"] - p["click"] for p in info["probes"]) - 0.5
        hi = min(p["arm"] - p["sent"] for p in info["probes"]) + 0.5
        assert lo <= hi
        upper, lower = [], []
        for i, p in enumerate(info["probes"][5:]):
            arm = result["milliseconds"][i]
            rendered = p["arm"] + arm
            lower.append(max(result["inputThroughMix"][i], rendered - p["click"] - hi))
            upper.append(min(arm, rendered - p["click"] - lo))
            assert abs(lower[-1] - info["lower"][i]) < 1e-4
            assert abs(upper[-1] - info["upper"][i]) < 1e-4
            assert 0 <= lower[-1] <= upper[-1] + 1e-4 and upper[-1] <= arm
        assert sum(ms <= 20 for ms in upper) == info["under20"]
        print(
            "Virtual pointer to cue, %d/100 upper bounds within 20 ms, worst %.3f ms. Rust input to block worst %.3f ms."
            % (info["under20"], max(upper), max(result["inputThroughMix"]))
        )
    else:
        left, right = result["stopFrames"]
        assert left == right and left > 0
        print(f"Stop all advanced both decks by {left} frames")
        take = folder / "Takes" / result["audioOnly"]
        assert (take / "master.wav").stat().st_size > 48000 * 3
        assert all(
            not (take / name).exists()
            for name in (
                "display.jsonl.gz",
                "moves.jsonl.gz",
                "levels.jsonl.gz",
                "readers.jsonl.gz",
            )
        )
        print("WAV only", result["checked"])
    print("PASS", scenario)
