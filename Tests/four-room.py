"""Both actual desktops load two tracks each. Capture and check them separately."""

from release_path import APP_PATH
from pathlib import Path
import json
import subprocess
import sys
import time

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
    strict=True
)
root.mkdir(parents=True, exist_ok=False)
started = time.monotonic()
children = {}
try:
    for role in ["host", "friend"]:
        children[role] = subprocess.Popen(
            [str(app / "Selecta.exe"), "--lab", str(root / role), "quad-" + role],
            cwd=app,
        )
    for proc in children.values():
        assert proc.wait(timeout=max(2, 95 - (time.monotonic() - started))) == 0
finally:
    for proc in children.values():
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)
checker = Path("target/release/replay-check.exe").resolve(strict=True)
reports = {}
for role in children:
    reports[role] = report = json.loads(
        (root / role / ("quad-" + role + ".json")).read_text(encoding="utf8")
    )
    print(
        role,
        {k: v for k, v in report.items() if k not in ("initial", "text", "ids")},
        flush=True,
    )

for role, r in reports.items():
    assert r.get("ok"), r.get("error")
    assert r["starts"] == [1, 1, 1, 1]
    assert r["before"] == ["host", "friend", "host", "friend"]
    assert r["after"] == ["host", "friend", "host", "host"]
    monitor = 2 if role == "host" else 3
    assert r["cue"] == [i == monitor for i in range(8)]
    take = root / role / "Takes" / r["take"]
    subprocess.run(
        ["node", "Tests/four.mjs", str(app / "Crate"), str(take), role], check=True
    )
    subprocess.run(
        [
            checker,
            str(app / "Crate"),
            str(take),
            str(take / "replayed.json"),
        ],
        check=True,
    )
    fx = root / role / "Takes" / r["fxTake"]
    assert r["activeColor"][2] == 0.25 and abs(r["activeColor"][1] + 0.68) < 0.0001
    assert (fx / "readers.jsonl").is_file()
    events = [
        json.loads(s)
        for s in (fx / "moves.jsonl").read_text(encoding="utf8").splitlines()
    ]
    assert events[0]["board"]["fx"] == "dub_echo"
    assert [e["board"]["fx"] for e in events if e["change"]["op"] == "select_fx"] == [
        "pitch",
        "filter",
    ]
    assert [e["who"] for e in events if e["change"]["op"] == "select_fx"] == [
        "friend",
        "host",
    ]
    subprocess.run(
        [
            checker,
            str(app / "Crate"),
            str(fx),
            str(fx / "replayed.json"),
        ],
        check=True,
    )
    proof = json.loads((fx / "replayed.json").read_text(encoding="utf8"))
    assert proof["entry_jumps_ABCD"] == [1] * 4 and proof["interior_effect_seeks"] >= 2
    assert proof["worst_absolute_sample_difference"] < 1e-6
assert reports["host"]["ids"] == reports["friend"]["ids"]
print("PASS four decks, two clients and live handoff")
