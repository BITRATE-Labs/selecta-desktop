"""Drive real MIDI Learn UI and decoder using simulated devices on identical channel and CC."""
from release_path import APP_PATH
from pathlib import Path
import sys,json
from room_lab import digest,run_desktops,read

root=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True)
root.mkdir(parents=True)
photos=["choose","listen","assign","conflict","saved","compact","large","live","back"]
first=run_desktops(root,app,["one"],"mapping",{t:"one" for t in photos},timeout=150)["one"]
bindings=read(root/"one"/"midi.json")
assert bindings["b.fader"]=={"port":"lab-spare","status":177,"number":19,"reverse":True}
assert len(bindings)==3
second=run_desktops(root,app,["review"],"mapping",{"edit":"review"},timeout=80)["review"]
remaining=read(root/"one"/"midi.json")
assert second["restored"] and "b.fader" not in remaining and len(remaining)==2
cases={**first["cases"],**second["cases"]}
for name,row in cases.items():
    print(name,row)
    assert row["targets"]>89 and not row["blocked"] and not row["overflow"],row
report=dict(app=digest((app/"Selecta.exe").read_bytes()),cases=cases,simulated=True,proof=first["proof"],controls=first["actions"],restored=second["restored"])
(root/"midi-learn.json").write_text(json.dumps(report,indent=2)+"\n")
