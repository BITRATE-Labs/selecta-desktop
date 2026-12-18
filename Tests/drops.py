"""Explorer drop checks with real files. Debugging is confined to this fresh WebView."""
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import wave
import xml.etree.ElementTree as ET
from room_lab import run_desktops

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2]).resolve(strict=True)
target = root / "Selection"
target.mkdir(parents=True)
assert not (root/"one").exists()
names = ["Alpha.wav", "β.wav", "C.wav", "Delta.wav", "Echo.wav", "Fox.wav", "Golf.wav", "Other.wav"]
for i,name in enumerate(names):
    with wave.open(str(target/name),"wb") as w:
        w.setparams((2,2,48000,0,"NONE","NONE"))
        buf = [round(1024*math.sin(math.tau*(20+i)*j/4800)) for j in range(4800)]
        w.writeframes(b"".join(struct.pack("<hh",v,v) for v in buf)*140)
(target/"notes.txt").write_text("untouched")
(target/"broken.wav").write_text("incomplete")
def hashes():
    return {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in target.iterdir()}
before=hashes()
imports=root/"one"/"Imports"
imports.mkdir(parents=True)
xml=ET.Element("DJ_PLAYLISTS",Version="1.0.0")
collection=ET.SubElement(xml,"COLLECTION",Entries="1")
ET.SubElement(collection,"TRACK",TrackID="1",Name="Alpha",Location=(target/"Alpha.wav").as_uri().replace("file:///","file://localhost/"))
lists=ET.SubElement(xml,"PLAYLISTS")
folder=ET.SubElement(lists,"NODE",Name="ROOT",Type="0",Count="1")
linked=ET.SubElement(folder,"NODE",Name="Late shift",Type="1",KeyType="0",Entries="1")
ET.SubElement(linked,"TRACK",Key="1")
export=imports/"rekordbox.xml"
ET.ElementTree(xml).write(export,encoding="utf-8",xml_declaration=True)
original=export.read_bytes()
driver = subprocess.Popen(["node",str(Path(__file__).with_name("drop-driver.mjs")), str(root)])
try:
    os.environ["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"]="--remote-debugging-port=0"
    read = run_desktops(root,app,["one"],"drops",{"library":"one"},timeout=45)["one"]
    assert driver.wait(timeout=5)==0
finally:
    if driver.poll() is None:
        driver.terminate()
    driver.wait(timeout=5)
assert read["ok"] and hashes()==before
assert export.read_bytes()==original
assert read["linked"]==[before[p] for p in ("Alpha.wav","Delta.wav","β.wav")]
assert read["playing"]==[True,False]
assert read["loaded"]==[before[p] for p in ("Echo.wav","Golf.wav")]
assert read["playlist"]==[before[p] for p in ("Alpha.wav","Delta.wav","β.wav","C.wav","β.wav")]
catalog = json.loads((root/"one"/"collection.json").read_text(encoding="utf8"))
assert len(catalog["entries"])==7
assert sorted(row["id"] for row in catalog["entries"])==sorted(before[p] for p in names[:-1])
print("PASS library, playlist, order, linked refresh, deck, live protection, waveform, invalid files, original bytes")
