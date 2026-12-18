"""Isolated Windows packaged-app regression. Uses only the app's local QA hooks."""

from release_path import APP_PATH
from pathlib import Path
import subprocess
import sys
import time
import json

exe = Path(
    sys.argv[2] if len(sys.argv) > 2 else f"{APP_PATH}/Selecta.exe"
).resolve(strict=True)
root = Path(sys.argv[1]).resolve()
root.mkdir(parents=True, exist_ok=False)
roles = ("host", "friend")
started = time.monotonic()
procs = []
try:
    for role in roles:
        procs.append(
            subprocess.Popen(
                [str(exe), "--lab", str(root / role), role], cwd=exe.parent
            )
        )
    for proc in procs:
        rc = proc.wait(timeout=max(1, 75 - (time.monotonic() - started)))
        if rc:
            raise RuntimeError(f"Windows application returned {rc}")
finally:
    for proc in procs:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)
results = [
    json.loads((root / role / (role + ".json")).read_text(encoding="utf-8"))
    for role in roles
]
for result in results:
    print(
        json.dumps(
            {k: v for k, v in result.items() if k not in ("text", "initial")}, indent=2
        )
    )
if not all(
    r.get("ok") and r.get("starts") == [1, 1] and r.get("reconnects", 0) > 0
    for r in results
):
    raise RuntimeError("An isolated client failed. See the local reports.")
host, friend = results
assert host["sameTitle"] != friend["sameTitle"]
assert host["edits"] == friend["edits"]
assert host["owners"] == friend["owners"]
assert host["actor"] == "host" and friend["actor"] == "friend"
assert friend.get("blocked")
print("PASS packaged pair in %.3fs" % (time.monotonic() - started))
