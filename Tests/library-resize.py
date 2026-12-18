"""Count fully visible tracks and sources, move both dividers, and restart with sizes locked."""
from release_path import APP_PATH
from pathlib import Path
import json,sys
from room_lab import digest,run_desktops

root=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True)
root.mkdir(parents=True)
photos=["desktop","more-tracks","more-waves","rows","quad","small","full-hd","large","locked"]
data=run_desktops(root,app,["one"],"resize",{name:"one" for name in photos},timeout=155)["one"]["sections"]
restart=run_desktops(root,app,["review"],"resize",{},timeout=60)["review"]["sections"]["persisted"]
assert all(data["locked"][key]==restart[key] for key in ["desk","waves","library"])
summary={}
for name,d in data.items():
    rows=[p["rows"] for p in d["panes"]]
    lists=[p["lists"] for p in d["panes"]]
    print(name, d["screen"], rows, lists, "decks",d["desk"],"waves",d["waves"])
    assert min(rows)>=({"small":6,"quad":3,"rows":3,"full-hd":16,"large":16}.get(name,8)),(name,rows)
    assert all(w<=300 for w in [p["search"] for p in d["panes"]])
    assert not d["checks"]["cuts"] and not d["checks"]["clipped"],(name,d["checks"]["cuts"],d["checks"]["clipped"])
    summary[name]=dict(screen=d["screen"],tracks=rows,sources=lists,decks=d["desk"],waves=d["waves"],library=d["library"])
report={"app":digest((app/"Selecta.exe").read_bytes()),"locked_after_restart":True,"cases":summary}
(root/"library-resize.json").write_text(json.dumps(report,indent=2)+"\n")
