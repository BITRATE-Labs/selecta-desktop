"""No live service, account, publication, clipboard use or paid playback."""
from release_path import APP_PATH, app_argument
from pathlib import Path
import json, shutil, struct, sys, time, zlib
from room_lab import digest, read, run_desktops

root=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True)
root.mkdir(parents=True)
folder=root/"one"/"Fixtures"
folder.mkdir(parents=True)
for name in ("playlist-list","playlist","track-1","track-2"):
    shutil.copyfile("Tests/selecta/"+name+".json",folder/(name+".json"))
personal=read(folder/"playlist.json")
next(t["platform"] for t in personal["targets"] if "platform" in t)["externalRef"]="/v4/catalog/tracks/7001234/"
(folder/"playlist.json").write_text(json.dumps(personal))
from beatport import render
(folder.parent/"Imports").mkdir(exist_ok=True)
render(folder.parent/"Imports"/"copy.wav",779)
shutil.copyfile("Tests/vrdex/person.json",folder/"person.json")
event=read(Path("Tests/vrdex/event.json"))
offset=int(time.time()*1000)-30000-event["startAt"]
for row in [event,*event["lineup"],*event["slots"]]:
    for k in ("startAt","endAt"):
        if k in row:row[k]+=offset
(folder/"event.json").write_text(json.dumps(event))
# A public preview can lack an event ID. Resolve it from the set catalog.
preview={k:event[k] for k in ("title","slug","communityName","communitySlug","startAt","endAt","status","source")}
(folder/"gigs.json").write_text(json.dumps({"events":[preview, dict(preview,slug="cancelled",status="cancelled")]}))
slots=[]
for index, row in enumerate(event["lineup"]):
    item={k:row[k] for k in ("displayLabel","startAt","endAt","position")}
    if index==0:
        credits=[{"label":"Oxide Cloud","profile":{"slug":"oxide-cloud","id":"person-0101"}},{"label":"Otter Deck","profile":{"slug":"otter-deck","id":"person-0102"}}]
    else:
        # Identical name to the selected DJ, but a different profile.
        credits=[{"label":"Oxide Cloud","profile":{"slug":"oxide-guest","id":"person-0103"}}]
    slots.append(dict(item,id=row["key"],artists=credits,recordings=[]))
catalog={"eventId":event["id"],"title":event["title"],"slug":event["slug"],"sets":slots}
(folder/"sets.json").write_text(json.dumps(catalog))

def chunk(name,data):
    return struct.pack(">I",len(data))+name+data+struct.pack(">I",zlib.crc32(name+data))
def pixel(x,y):
    if (x-37)**2+(y-24)**2<122:return bytes([255,180,109])
    if y>47-abs(x-22)*.33:return bytes([64,202,181])
    if y>37+abs(x-20)*.42:return bytes([148,117,239])
    return bytes([31,48,89])
raw=b"".join(b"\0"+b"".join(pixel(x,y) for x in range(64)) for y in range(64))
(folder/"icon.png").write_bytes(b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">IIBBBBB",64,64,8,2,0,0,0))+chunk(b"IDAT",zlib.compress(raw))+chunk(b"IEND",b""))
photos=["playlist","unresolved","local-beatport","connect","event","profile","my-sets","incompatible","linked"]
first=run_desktops(root,app,["one"],"connections",{k:"one" for k in photos},timeout=110)["one"]
second=run_desktops(root,app,["review"],"connections",{},timeout=60)["review"]
assert first["ok"] and second["ok"] and second["removed"] and first["staleBlocked"]
assert first["room"]["width"]==64 and first["room"]["network"]==first["build"]["network"]
assert first["playlist"]==second["playlist"]
assert first["setReview"]=={"url":"https://sandbox.vrdex.net/phantom-ridge/events/practice-lagoon#set-slot-1","staleRejected":4,"observation":False,"sharedRows":1}
assert first["beatport"]=={"afterLink":4,"afterUnlink":3,"afterChoosingExisting":4}
demo=read(app/"Crate"/"crate.json")
assert first["playlist"]["ids"]==[demo[i]["id"] for i in (0,1,0)]
collection=read(root/"one"/"collection.json")
assert "oxide-cloud" not in json.dumps(collection) and "memberKey" not in json.dumps(collection)
assert len(collection["catalog"]["selecta_links"])==1
results={"exe_sha256":digest((app/"Selecta.exe").read_bytes()),"rerun":f"python -B Tests/services.py work/another-connections {app_argument(app)}","fixtures":True,"room_transport":"private loopback","removed":second["removed"],"restart":second["playlist"],"photos":{k:digest((root/(k+".png")).read_bytes()) for k in photos},**{k:first[k] for k in ["build","room","preview","playlist","beatport","staleBlocked","incompatible","lineup","setReview"]}}
# The dry-run target is asserted above. Keep destinations out of saved reports.
review = first["setReview"]
results["setReview"] = {k: review[k] for k in ("observation", "sharedRows", "staleRejected")}
results["setReview"]["matchedEventLink"] = True
(root/"results.json").write_text(json.dumps(results,indent=2))
print("Restored 3 occurrences with one repeated edit. Stale write blocked. Profile attached and detached on loopback.")
