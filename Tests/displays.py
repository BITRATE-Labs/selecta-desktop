"""Check actual isolated WebView layouts and images. No OS scale setting is changed."""

from release_path import APP_PATH, app_argument
from pathlib import Path
import json
import struct
import subprocess
import sys
from room_lab import read, digest, run_desktops

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(strict=True)
cases = read(Path("Tests/display-cases.json"))
names = ["-".join(map(str,c)) for c in cases]
if "--analyze-only" not in sys.argv[3:]:
    root.mkdir(parents=True)
    run_desktops(root,app,["one"],"displays",{k:"one" for k in [*names,"quad","text-options"]},timeout=360)
report=read(root/"one"/"displays-one.json")
assert report["ok"]
assert set(names)==set(report["cases"])
results={
    "exe_sha256":digest((app/"Selecta.exe").read_bytes()),
    "rerun":f"python -B Tests/displays.py work/another-displays {app_argument(app)}",
    "host":report["native"],
    "method":"Physical client area, WebView2 zoom relative to host DPI, app text size, control hit and overflow tests, window pixels",
    "systems":"One Windows test system, no changes to system settings",
    "cases":{},
}

def sample_edges(path,rects,ratio):
    # The old shared-label backing made a sudden horizontal edge at the
    # top and bottom. Check both sides of the divider, outside the letters.
    raw=subprocess.check_output(["ffmpeg","-v","error","-nostdin","-i",str(path),"-pix_fmt","rgb24","-f","rawvideo","pipe:1"])
    w,h=struct.unpack(">II",path.read_bytes()[16:24])
    assert len(raw)==w*h*3
    offsets=[]
    for left,top,width,height in rects:
        for fraction in (.34,.66):
            x=round((left+fraction*width)*ratio)
            for edge in (top,top+height):
                y=round(edge*ratio)
                # End at the fade itself below FX. One pixel further can
                # be an illuminated headphone cue on compact mixers.
                for j in (range(y-round(3*ratio)-1,y+2) if edge==top else range(y-2,y)):
                    pos=(w*j+x)*3
                    if pos<0 or pos+3*w+3>len(raw):continue
                    offsets.append(max(abs(raw[pos+c]-raw[pos+3*w+c]) for c in range(3)))
    return max(offsets,default=-1)

bad=[]
for name in [*names,"quad"]:
    row=report["quad"] if name=="quad" else report["cases"][name]
    desired=[1920,1080,125,125] if name=="quad" else list(map(int,name.split("-")))
    w,h,dpi,pct=desired
    path=root/(name+".png")
    image=path.read_bytes()
    size=struct.unpack(">II",image[16:24])
    meta=row["points"]
    dpr=meta["dpr"]
    view=row["view"]
    problems=[]
    if size!=(w,h):problems.append(["client_size",size])
    if abs(dpr*100-dpi)>.25:problems.append(["scale",dpr])
    if max(abs(meta[k]*dpr-s) for k,s in zip(("width","height"),size))>max(3,dpr):problems.append(["viewport",meta])
    if abs(row["label"]["root"]-pct/10)>.02:problems.append(["text",row["label"]["root"]])
    if row["buttons"]!=32:problems.append(["pads",row["buttons"]])
    if min(row["rows"],default=-1)<12:problems.append(["selected_row",row["rows"]])
    for k in ("error","overflow","obscured"):
        if view.get(k):problems.append([k,view[k]])
    for k in ("cuts","clipped"):
        if row[k]:problems.append([k,row[k]])
    for fader,rails in row["parts"]["faders"].items():
        travel=[r["travel"] for r in rails]
        if len(travel)!=4 or max(travel)-min(travel)>1 or min(travel)<(42 if fader=="channel" else 57):
            problems.append(["travel",fader,travel])
        for r in rails:
            if r["misses"] or r["offset"]>1:
                problems.append(["fader",r])
    edge=sample_edges(path,row["gaps"],dpr)
    if not 0<=edge<=5:problems.append(["edge",edge])
    results["cases"][name]={"area":size,"logical":meta,"text":pct,"labels":row["label"],"layout":row["parts"],"visibleRowPixels":row["rows"],"dividerDelta":edge,"png":digest(image),"issues":problems}
    if problems:
        bad.append(name)
        print(name,str(problems)[:270],flush=True)
results["failed"]=bad
(root/"results.json").write_text(json.dumps(results,indent=2))
print(len(names),"display cases plus four-pane layout,",len(bad),"failed")
assert not bad,bad
