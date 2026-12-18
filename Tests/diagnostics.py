"""Exercise a bounded MIDI check and compare the saved bytes to the visible preview."""
from release_path import APP_PATH, app_argument
from pathlib import Path
import sys,json,csv
from room_lab import digest,run_desktops
root=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True)
root.mkdir(parents=True)
pictures=("connections","listener","report","map")
r=run_desktops(root,app,["one"],"diagnostics",{k:"one" for k in pictures},timeout=85)["one"]
files=list((root/"one"/"Checks").glob("*"))
assert len(files)==1 and files[0].read_bytes()==r["preview"].encode()
assert r["ok"] and r["protection"]==dict(stale=True,blocked=True,starts=1,afterClose=0)
report=json.loads(r["preview"])
for term in ["lab-flx","lab-spare","selecta desktop","selecta lab","invite","key","token","fileId","file_path","https:","Glass Orchard","Spare","sensitive","\\\\","member","track","slug","username","device_name"]:
    assert term.casefold() not in r["preview"].casefold(),term
assert report["test_profile"] and report["session"]["kind"]=="solo"
audio=report["audio"]
assert audio["simulated"] and audio["callbacks"]>0 and audio["last_block_frames"]==240
assert audio["output_hz"]==48000 and audio["longest_interval_us"]>0
midi=report["midi"]
assert midi["inputs"]==2 and midi["messages"]==216 and not midi["listening"]
assert len(midi["events"])==128 and midi["dropped_from_report"]==88
assert [e["input"] for e in midi["events"][-4:]]==[2,2,2,1]
assert [e["status"] for e in midi["events"][-4:]]==[226,146,130,144]
assert [e["us"] for e in midi["events"]]==sorted(e["us"] for e in midi["events"])
assert report["controls"] == {"active":False,"hits":[]}
with next((root/"one"/"Exports").glob("*.actions.csv")).open(encoding="utf8",newline="") as f:
    actions=list(csv.DictReader(f))
assert all(None not in row and row["input"] for row in actions)
expected = {("Lock","mouse"), ("Lock","touch"), ("Lock","pen"), ("Play","keyboard"), ("Pause","midi")}
assert expected <= {(row["control"],row["input"]) for row in actions},[(r["control"],r["input"]) for r in actions]
results={
"counts":r["hits"],"exported_inputs":sorted(expected),
"exe_sha256":digest((app/"Selecta.exe").read_bytes()),
"rerun":f"python -B Tests/diagnostics.py work/another-check {app_argument(app)}",
"simulated":True,"preview_matched":True,
"file":files[0].name,"report_sha256":digest(files[0].read_bytes()),
"photos":{k:digest((root/(k+".png")).read_bytes()) for k in pictures},
"protection":r["protection"],"messages":midi["messages"],"retained":len(midi["events"])}
(root/"results.json").write_text(json.dumps(results,indent=2))
print("216 control messages on two inputs, no unintended Play, one fresh start. Local report matches the preview.")
