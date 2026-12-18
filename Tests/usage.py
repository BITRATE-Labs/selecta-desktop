"""Exercise analytics settings through the packaged UI with the network sink absent."""

from release_path import APP_PATH, app_argument
import json
from pathlib import Path
import subprocess
import sys
import time
from lab_window import picture
from room_lab import digest, read

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
    strict=True
)
root.mkdir(parents=True, exist_ok=False)
home = root / "Test"
cases = []
for case in ["usage-start", "usage-again", "usage-off"]:
    with subprocess.Popen(
        [str(app / "Selecta.exe"), "--lab", str(home), case], cwd=app
    ) as child:
        try:
            if case == "usage-off":
                # Capture the empty project panel after the second restart.
                until = time.monotonic() + 8
                while child.poll() is None and time.monotonic() < until:
                    if (home / "usage-off.json").is_file() and picture(
                        child, root / "settings.png"
                    ):
                        break
                    time.sleep(0.02)
            assert child.wait(timeout=20) == 0
        finally:
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=10)
    report = read(home / (case + ".json"))
    assert report.get("ok"), report.get("error")
    cases.append({k: report[k] for k in ("scenario", "before", "after")})
    print(case, report["before"]["status"], report["after"]["status"])
assert all(c["after"]["status"] in ("off", "isolated") for c in cases)
assert not any(c["after"]["enabled"] for c in cases[1:])
cfg = read(home / "usage.json")
assert cfg["enabled"] is False and not cfg["project_token"]
assert (root / "settings.png").is_file()
(root / "results.json").write_text(
    json.dumps(
        {
            "exe_sha256": digest((app / "Selecta.exe").read_bytes()),
            "cases": cases,
            "rerun": f"python -B Tests/usage.py work/new-usage-profile {app_argument(app)}",
        },
        indent=2,
    )
)
