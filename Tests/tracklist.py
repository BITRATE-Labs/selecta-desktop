"""Read a production tracklist saved through the desktop using generated audio."""
from pathlib import Path
import csv
import json
import sys
from room_lab import run_desktops, read, digest, pcm

root=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2]).resolve(strict=True)
example=app/"Example"
root.mkdir(parents=True,exist_ok=False)
names=["take.json","levels.jsonl","moves.jsonl","display.jsonl","master.wav"]
def originals():
    return {f:digest((example/f).read_bytes()) for f in names}
before=originals()
proof=run_desktops(root,app,["one"],"tracklist",{"edit-labels":"one","review-labels":"one"})["one"]
path=Path(proof["path"]).resolve(strict=True)
assert path==root/"one"/"Exports"/"Tracklist.json"
assert list(path.parent.iterdir())==[path] and proof["private"]
assert originals()==before
raw=path.read_bytes()
export=json.loads(raw)
assert len(raw)<=192*1024 and proof["preview"]==export
assert proof["clipboard"].encode("utf-8")==raw
assert json.loads(proof["trimmedClipboard"])==proof["trim"]
# Verify every public span against the separately generated rehearsal report.
frames=len(pcm(example/"master.wav"))//8
assert frames==3177931 and frames==read(example/"take.json")["frames"]
entries=[{"label":name,"start":a,"end":b} for name,a,b in [
    ("Night Tide",0,frames),
    ("Signal Blue",2118621,2648276),
    ("Signal Blue",2913103,frames)]]
assert export==dict(version=1,sampleRate=48000,frames=frames,entries=entries)
with (example/"timeline.entries.csv").open(encoding="utf-8-sig") as f:
    original=list(csv.DictReader(f))
assert [(int(e["first_frame"]),int(e["end_exclusive"])) for e in original]==[(e["start"],e["end"]) for e in entries]
assert all(e["SHA256"].encode() not in raw for e in original)
assert proof["trim"]["entries"]==[dict(label="Night Tide",start=0,end=3028000),dict(label="Signal Blue",start=2841103,end=3028000)]
evidence=dict(export_sha256=digest(raw),exe_sha256=digest((app/"Selecta.exe").read_bytes()),source=before,unchanged=True,export=export,trim=proof["trim"],private_omitted=True)
evidence["clipboard"]=dict(sha256=digest(proof["clipboard"].encode("utf-8")),unchanged_file=True,trim_matches=True,simulated_sink=True)
(root/"proof.json").write_text(json.dumps(evidence,indent=2)+"\n")
print("PASS",path,digest(raw),"three passages, original WAV frames, private omission, edited recording range")
