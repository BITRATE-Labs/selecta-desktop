"""Run one host and a friend using separate packaged app profiles on loopback."""

from release_path import APP_PATH
from pathlib import Path
import json
import hashlib
import sys
import subprocess
import time

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
    strict=True
)
exe = app / "Selecta.exe"
root.mkdir(parents=True, exist_ok=False)
children = {}
stamp = {
    "sha256": hashlib.sha256(exe.read_bytes()).hexdigest(),
    "delay_ms": {"host": 13, "friend": 47},
    "pids": {},
}


def scenario(who):
    return "duet-flx10-parts-" + who


started = time.monotonic()
try:
    for who in ("host", "friend"):
        # The verifier compares exact samples, so keep the master neutral.
        (root / who).mkdir()
        (root / who / "decks.json").write_text(
            json.dumps(
                {
                    "output": {
                        "compressor": False,
                        "makeup": 0,
                        "headroom": 0,
                        "clip": False,
                        "rider": False,
                    }
                }
            )
        )
        p = subprocess.Popen(
            [str(exe), "--lab", str(root / who), scenario(who)], cwd=app
        )
        children[who] = p
        stamp["pids"][who] = p.pid
    (root / "processes.json").write_text(json.dumps(stamp, indent=2))
    for p in children.values():
        assert p.wait(timeout=max(1, 83 - (time.monotonic() - started))) == 0
finally:
    for p in children.values():
        if p.poll() is None:
            p.terminate()
            p.wait(timeout=10)
runs = {}
for who in children:
    runs[who] = a = json.loads(
        (root / who / (scenario(who) + ".json")).read_text(encoding="utf8")
    )
    print(who, a.get("ok"), a.get("error"), a.get("trace"), flush=True)
for who, a in runs.items():
    assert a.get("ok"), a.get("error")
    take = root / who / "Takes" / a["take"]
    subprocess.run(
        [
            str(Path("target/release/replay-check.exe").resolve(strict=True)),
            str(app / "Crate"),
            str(take),
            str(take / "replayed.json"),
        ],
        check=True,
    )
subprocess.run(
    ["node", "Tests/controller-room.mjs", str(root), str(app / "Crate")], check=True
)
