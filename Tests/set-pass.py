"""A short check of the real desktop with an isolated generated crate."""
from pathlib import Path
from room_lab import run_desktops,read,digest
import sys,json,shutil

root=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2]).resolve(strict=True)
root.mkdir(parents=True,exist_ok=False)
cached=len(sys.argv)>3
if cached:
    page=Path(sys.argv[3]).resolve(strict=True)
    assert page.name=='0007.four' and page.parent.name=='9a96407509e7f163272779c0097e1df060419f82fd720e2a96416e6293c0f891'
    target=root/"one"/"Stems-v1"/page.parent.name
    target.mkdir(parents=True)
    shutil.copyfile(page,target/page.name)
photos=["sampler","filter","obs","detailed","loop","align","cue"]
first=run_desktops(root,app,["one"],"set-pass",{k:"one" for k in photos},timeout=55 if cached else 210)["one"]
again=run_desktops(root,app,["review"],"set-pass",{"confirm":"review","review":"review"},timeout=42)["review"]
assert first["styledCue"] == again["restoredCue"] == {"ink":"violet","icon":"drop"}
assert first["reusedPage" if cached else "startedPage"]==7 and first["sampler"]["limits"]==2
assert any(r["from"]<=7<r["until"] for r in again["cached"])
assert read(root/"one"/"Takes"/first["recording"]/"take.json")["frames"]>=48000
result={"exe":digest((app/"Selecta.exe").read_bytes()),"first":first,"again":again}
(root/"result.json").write_text(json.dumps(result,indent=2),encoding="utf8")
print("Sampler, filters, looping, alignment, local OBS, review and cached restart passed.", "Reused a verified region." if cached else "Fresh stem estimate.")
