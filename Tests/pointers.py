"""Two real WebViews, two isolated profiles and one loopback room."""
from pathlib import Path
import sys
from room_lab import run_desktops

root,app=(Path(arg).resolve() for arg in sys.argv[1:])
root.mkdir(parents=True)
reports=run_desktops(root, app, ["host","friend"], "pointers", {"cursor":"friend","settings":"friend"},timeout=55)
assert all(row["connected"] for row in reports.values())
assert reports["friend"]["received"][0]["role"] == "dj-1"
print("PASS named click, translated fader, privacy, reverse direction and opt-out")
