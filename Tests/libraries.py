"""Open four independent collections in a clean Windows profile and restart it.

Usage: libraries.py <new folder> <app folder> [older app folder for the first half]
"""
from pathlib import Path
import base64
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
prior = Path(sys.argv[-1]).resolve(strict=True)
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

def cues(path, marks):
    """Add Serato's own cue tag to a WAV: an ID3 GEOB frame in a chunk."""
    body = b"\x01\x01"
    for pad, ms, color, name in marks:
        value = bytes((0, pad)) + ms.to_bytes(4, "big") + b"\0" + bytes.fromhex(color) + b"\0\0" + name.encode() + b"\0"
        body += b"CUE\0" + len(value).to_bytes(4, "big") + value
    text = base64.b64encode(body + b"\0").rstrip(b"=")
    frame = b"\0application/octet-stream\0\0Serato Markers2\0\x01\x01" + text + b"\0"
    def size(n): return bytes(n >> shift & 127 for shift in (21, 14, 7, 0))
    frame = b"GEOB" + size(len(frame)) + b"\0\0" + frame
    tag = b"ID3\x04\0\0" + size(len(frame)) + frame
    data = path.read_bytes() + b"ID3 " + struct.pack("<I", len(tag)) + tag + b"\0" * (len(tag) % 2)
    path.write_bytes(data[:4] + struct.pack("<I", len(data) - 8) + data[8:])

a,b,c,d = [track(name+".wav",hz) for name,hz in zip(("Shore","Shore VIP","Cafe 雨","Spare"),(87,137,187,227))]
cues(a, [(0,0,"cc0000","Start"),(1,1000,"cc8800","Vocal"),(4,2500,"00cc00","Drop"),(6,4000,"00cccc","Out")])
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

def crate(order, kind="Crate"):
    return tlv("vrsn","1.0/Serato ScratchLive "+kind)+b"".join(tlv("otrk",tlv("ptrk",relative(file))) for file in order)
crate_file=crates/"Night%%Vinyl.crate"
crate_file.write_bytes(crate([a,b,missing,a]))
(crates/"Warm up.crate").write_bytes(crate([b]))
smart=crates.parent/"SmartCrates"
smart.mkdir()
(smart/"Night≫≫Low Lane.scrate").write_bytes(crate([a,b],"Smart Crate"))
order="".join("[crate]"+name+"\n" for name in ("Night","Night%%Vinyl","Night≫≫Low Lane","Warm up"))
(crates.parent/"neworder.pref").write_bytes(("[begin record]\n"+order+"[end record]\n").encode("utf-16-be"))
sessions=crates.parent/"History"/"Sessions"
sessions.mkdir(parents=True)
def played(number,path):
    fields=((1,number.to_bytes(4,"big")),(2,("/"+relative(path)+"\0").encode("utf-16-be")),(28,(1795000000).to_bytes(4,"big")),(50,b"\x01"))
    return tlv("oent",tlv("adat",b"".join(key.to_bytes(4,"big")+len(value).to_bytes(4,"big")+value for key,value in fields)))
(sessions/"1.session").write_bytes(tlv("vrsn","1.0/Serato Scratch LIVE Review")+played(1,b)+played(2,a))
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
initial=run_desktops(root,prior,["one"],"libraries",{"linked":"one","shelves":"one"},timeout=80)["one"]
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
again=run_desktops(root,app,["restart"],"libraries",{"reopened":"restart","unlinked":"restart","elsewhere":"restart","found":"restart"},timeout=60)["restart"]
assert inventory()==before
assert again["updated"]==[digest(b),digest(a),digest(d),"missing",digest(a)]
assert again["remaining"]==["Rekordbox","VirtualDJ","iTunes"]
assert again["found"]==["Night / Vinyl","Night / Low Lane (smart crate)","Warm up","History / 2026-11-18"]
result=dict(executable=digest(app/"Selecta.exe"),initial=initial,restarted=again,originalsPreserved=True)
(root/"proof.json").write_text(json.dumps(result,indent=2),encoding="utf-8")
print("PASS mixed libraries, lazy binding, stale edits, repeated entries, cues, local changes and restart")
