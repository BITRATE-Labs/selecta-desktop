"""Exercise a real WebView2 range and a high-rate replay drag on a fresh profile."""
import json
import os
from pathlib import Path
import subprocess
import sys
from room_lab import digest, run_desktops, source

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2]).resolve(strict=True)
root.mkdir(parents=True,exist_ok=False)
source(root / "one", 0)
driver = subprocess.Popen(["node", str(Path(__file__).with_name("replay-driver.mjs")), str(root)])
try:
    os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = "--remote-debugging-port=0"
    result = run_desktops(root, app, ["one"], "replay", {"drag": "one"}, timeout=45)["one"]
    assert driver.wait(timeout=5) == 0
finally:
    if driver.poll() is None:
        driver.terminate()
    driver.wait(timeout=5)

proof = {key: result[key] for key in ("frames", "drag", "release", "keyboard", "space", "cancelled", "measured", "burst")}
proof["executable"] = digest((app / "Selecta.exe").read_bytes())
assert proof["drag"]["target"] == proof["release"]["at"]
assert proof["release"]["at"] - 1 == proof["keyboard"]
assert 36_000 <= proof["space"] < proof["frames"]
assert proof["drag"]["seeks"] == 0 and proof["release"]["seeks"] == 1
assert proof["burst"]["seeks"] == 1 and proof["cancelled"]
print(json.dumps(proof))
(root / "proof.json").write_text(json.dumps(proof, indent=2), encoding="utf8")
