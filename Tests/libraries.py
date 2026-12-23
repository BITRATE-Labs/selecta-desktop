"""Open four independent collections in a clean Windows profile and restart it."""
from pathlib import Path
import hashlib
import json
import math
import plistlib
import struct
import sys
import threading
import time
import wave
import xml.etree.ElementTree as ET
from room_lab import run_desktops

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2]).resolve(strict=True)
root.mkdir(parents=True)
source = root / "one" / "Imports"
audio = source / "Audio"
crates = source / "_Serato_" / "Subcrates"
lists = source / "VirtualDJ" / "MyLists" / "Friday"
for directory in (audio, crates, lists):
    directory.mkdir(parents=True)

def track(name, hz):
    path = audio / name
    with wave.open(str(path), "wb") as file:
        file.setparams((2, 2, 48000, 0, "NONE", "NONE"))
        data = b"".join(struct.pack("<hh", int(8900*math.sin(i*math.tau*hz/48000)), int(6500*math.cos(i*math.tau*hz/48000))) for i in range(48000))
        file.writeframes(data * 6)
    return path

def tlv(tag, data):
    if isinstance(data, str):
        data = data.encode("utf-16-be")
    return tag.encode("ascii") + len(data).to_bytes(4, "big") + data

def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

a,b,c,d = [track(name+".wav",hz) for name,hz in zip(("Shore","Shore VIP","Cafe 雨","Spare"),(87,137,187,227))]
missing = audio / "Unavailable.wav"
apple = source / "iTunes" / "iTunes Music Library.xml"
apple.parent.mkdir()
apple.write_bytes(plistlib.dumps({
    "Tracks": {str(i): {"Track ID":i,"Name":file.stem,"Location":file.as_uri()} for i,file in enumerate((a,b),1)},
    "Playlists":[{"Playlist ID":3,"Name":"Two versions","Playlist Items":[{"Track ID":i} for i in (2,1,2)]}]
}))
record = ET.Element("DJ_PLAYLISTS",Version="1.0.0")
items = ET.SubElement(record,"COLLECTION",Entries="1")
ET.SubElement(items,"TRACK",Name="Opening",TrackID="1",Artist="Ridge",Location=d.as_uri().replace("file:///","file://localhost/"))
group = ET.SubElement(ET.SubElement(record,"PLAYLISTS"),"NODE",Name="ROOT",Type="0",Count="1")
ET.SubElement(ET.SubElement(group,"NODE",Name="First hour",Type="1",KeyType="0",Entries="1"),"TRACK",Key="1")
ET.ElementTree(record).write(source/"rekordbox.xml",encoding="utf-8",xml_declaration=True)
def relative(path):
    return path.relative_to(source).as_posix()

def crate(order):
    return tlv("vrsn","1.0/Serato ScratchLive Crate")+b"".join(tlv("otrk",tlv("ptrk",relative(file))) for file in order)
crate_file=crates/"Night%%Vinyl.crate"
crate_file.write_bytes(crate([a,b,missing,a]))
database=tlv("vrsn","2.0/Serato ScratchLive Database")
for file in (a,b):
    database+=tlv("otrk",tlv("pfil",relative(file))+tlv("tsng","Shore")+tlv("tart","Low Lane")+tlv("tbpm","174")+tlv("tkey","Fm"))
(crates.parent/"database V2").write_bytes(database)
v=ET.Element("VirtualDJ_Database",Version="8.5")
for file in (b,c):
    item=ET.SubElement(v,"Song",FilePath=str(file),FileSize=str(file.stat().st_size))
    ET.SubElement(item,"Tags",Author="Ridge",Title="Shore",Key="Cm",Bpm="0.5")
    ET.SubElement(item,"Infos",SongLength="6",PlayCount="16")
    ET.SubElement(item,"Poi",Type="beatgrid",Pos="0.125")
    ET.SubElement(item,"Poi",Type="cue",Name="Break",Num="1",Pos="1.25")
    ET.SubElement(item,"Poi",Type="loop",Name="Ride",Pos="2",Size="4",Num="-1",Slot="3")
ET.ElementTree(v).write(source/"VirtualDJ"/"database.xml",encoding="utf-8",xml_declaration=True)
setlist=ET.Element("VirtualFolder",ordered="yes")
for i,file in enumerate((c,b,c,missing)):
    ET.SubElement(setlist,"song",path=str(file),idx=str(i))
ET.ElementTree(setlist).write(lists/"Cabin.vdjfolder",encoding="utf-8",xml_declaration=True)

def inventory():
    return {str(file.relative_to(source)):digest(file) for file in source.rglob("*") if file.is_file()}

failure=[]
def change_selected():
    for _ in range(1500):
        if (root/"event-swap").exists():
            # A same-size replacement on disk cannot use an earlier selection.
            try:
                track(c.name,367)
                (root/"event-swapped").touch()
            except Exception as exc:
                failure.append(str(exc))
            return
        time.sleep(.04)
    failure.append("No edit replacement requested")

before=inventory()
thread=threading.Thread(target=change_selected,daemon=True)
thread.start()
initial=run_desktops(root,app,["one"],"libraries",{"linked":"one","shelves":"one"},timeout=80)["one"]
thread.join(timeout=2)
assert not failure and not thread.is_alive()
after=inventory()
assert set(before)==set(after)
assert [k for k in before if before[k]!=after[k]]==[str(c.relative_to(source))]
assert initial["discovered"]
assert initial["ids"]==[digest(a),digest(c),digest(b)]
assert initial["refused"]==2
assert initial["copy"]==[digest(a),digest(d),digest(b),digest(a)]
assert initial["markers"]==[60000,96000,192000]

# Change just one external playlist while Selecta is closed.
crate_file.write_bytes(crate([b,a,missing,a]))
before=inventory()
again=run_desktops(root,app,["restart"],"libraries",{"reopened":"restart"},timeout=60)["restart"]
assert inventory()==before
assert again["updated"]==[digest(b),digest(a),digest(d),"missing",digest(a)]
assert again["remaining"]==["Rekordbox","VirtualDJ","iTunes"]
result=dict(executable=digest(app/"Selecta.exe"),initial=initial,restarted=again,originalsPreserved=True)
(root/"proof.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
print("PASS mixed libraries, lazy binding, stale edits, repeated entries, cues, local changes and restart")
