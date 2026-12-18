"""Compare both deck layouts in the packaged Windows app using a clean profile."""
from release_path import APP_PATH, app_argument
from pathlib import Path
import json
import struct
import wave
import sys
from room_lab import read, digest, run_desktops

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True)
photos = ["empty","muted-parts","grid-nudge","source","time","hint","sound","headphones","pads","small-pads","small-time","large-time","large-pads","expanded","closed-faders","no-bank","flag","live-clip","small-clip","copied-clip"]
root.mkdir(parents=True)
run_desktops(root,app,["one"],"tools",{k:"one" for k in photos},timeout=135)
report=read(root/"one"/"tools-one.json")
assert report["ok"] and report["starts"]==[1,1,1,0]
assert report["positions"]["starts"]==report["sync"]["starts"]==0
assert report["sync"]["leaderBpm"]==report["sync"]["bpmAfter"]
bad={}
for name,row in report["cases"].items():
    details={**row["view"],**row}
    issues={k:details.get(k) for k in ["error","overflow","obscured","cuts","clipped"] if details.get(k)}
    if issues:bad[name]=issues
result={"exe_sha256":digest((app/"Selecta.exe").read_bytes()),"rerun":f"python -B Tests/deck-tools.py work/another-tools {app_argument(app)}","images":{k:digest((root/(k+".png")).read_bytes()) for k in photos},"failed":bad,**{k:report[k] for k in ["starts","positions","sync","sources","hint","cases","liveSwitch","closedFaders","pausedMemory","liveMemories"]}}
result["nudgeGrid"]=report["nudgeGrid"]
result["sound"]=report["sound"]
clip=result["clip"]=report["clip"]
master=(root/"one"/"Takes"/clip["name"]/"master.wav").read_bytes()
offset=master.index(b"data")+8
begin,end=clip["selected"]["start"],clip["selected"]["end"]
assert (len(master)-offset)//8>=clip["recordedAfter"]>end
files=list((root/"one"/"Clips").glob("*.wav"))
assert len(files)==1
with wave.open(str(files[0]),"rb") as wav:
    assert (wav.getframerate(),wav.getnchannels(),wav.getsampwidth(),wav.getnframes())==(48000,2,2,end-begin)
    data=wav.readframes(end-begin)
worst=0
peak=0
for i,(left,right) in enumerate(struct.iter_unpack("<hh",data)):
    a,b=struct.unpack_from("<ff",master,offset+(begin+i)*8)
    gain=min(1,i/4799,(end-begin-i-1)/16799)*32767
    peak=max(peak,abs(left),abs(right))
    worst=max(worst,abs(left-a*gain),abs(right-b*gain))
assert peak>150 and worst<0.55,(peak,worst)
assert data[:4]==data[-4:]==bytes(4)
clip["worst_lsb"]=worst
clip["clip_sha256"]=digest(files[0].read_bytes())
(root/"results.json").write_text(json.dumps(result,indent=2))
print(len(photos),"screenshots,",len(report["cases"]),"layouts,",len(bad),"failed")
for name,issues in bad.items():print(name,str(issues)[:270])
assert not bad
