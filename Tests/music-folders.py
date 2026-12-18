"""Exercise music discovery and exact deck loading using two isolated app launches."""

import json
import math
import os
from pathlib import Path
import struct
import subprocess
import sys
import threading
import time
import wave

from release_path import APP_PATH, app_argument
from room_lab import digest, run_desktops

SECONDS = 20
ARTIST = "Sand Rail"
TITLES = [
    "Late Transit", "Harbor Glass", "Whitecap", "Open Late", "Wide Turn",
    "Blue Window", "Twin Lights",
]


def original(path):
    with wave.open(str(path), "wb") as audio:
        audio.setparams((2, 2, 48000, 0, "NONE", ""))
        for s in range(SECONDS):
            block = bytearray()
            for i in range(48000):
                t = s + i / 48000
                a = 2 * math.pi * t
                bass = 8800 * math.sin(a * (54 + 0.06 * t)) * (0.3 + 0.7 * math.exp(-9 * ((t * 2.9) % 1)))
                left = bass + 6900 * math.sin(a * (235 + 1.8 * t)) + 1700 * math.sin(a * 1442)
                right = bass + 4000 * math.sin(a * (431 + 0.17 * t ** 2)) + 2150 * math.cos(a * 2157)
                block.extend(struct.pack("<hh", round(left), round(right)))
            audio.writeframes(block)


def encode(source, out, title, *args, **tags):
    out.parent.mkdir(exist_ok=True, parents=True)
    meta = {"title": title, "artist": ARTIST, **tags}
    flags = [v for k, value in meta.items() for v in ["-metadata", k + "=" + str(value)]]
    subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", str(source),
                    *args, *flags, str(out)], check=True)
    stamp = time.time() - 10
    os.utime(out, (stamp, stamp))
    return digest(out.read_bytes())


def run(root, app):
    p = root / "one"
    incoming = p / "LibraryOne" / "Tracks"
    extra = p / "LibraryTwo"
    extra.mkdir(parents=True)
    original(root / "studio.wav")
    src = root / "studio.wav"
    local = p / "Imports" / "510401_Sand Rail - Late Transit.mp3"
    before = encode(src, local, TITLES[0], "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "256k")
    best = encode(src, incoming / "track 08.flac", TITLES[0], "-c:a", "flac")
    code = encode(src, incoming / "02.flac", TITLES[1], "-af", "volume=0.81", ISRC="QA0012600002")
    plain = incoming / (ARTIST + " - Whitecap.wav")
    plain.write_bytes(src.read_bytes())
    encode(src, incoming / "mix A.flac", TITLES[3], "-af", "volume=0.85")
    encode(src, incoming / "mix B.flac", TITLES[3], "-af", "volume=0:enable=between(t\\,10\\,11)")
    encode(src, incoming / "VIP.flac", TITLES[4] + " (VIP)")
    (incoming / "unfinished.flac.crdownload").write_bytes(b"unfinished")
    (incoming / ".receiving.flac").write_bytes(b"incomplete")
    arrival = encode(src, root / "New.flac", TITLES[6], "-af", "volume=0.64")
    items = {}
    for i, title in enumerate(TITLES, 1):
        fields = dict(Name=title, Artist=ARTIST, TotalTime=str(SECONDS), BeatportID=str(510400+i))
        if i == 2:
            fields["ISRC"] = "QA0012600002"
        items[f"rb:{i}"] = {"fields": fields, "issue": "Beatport reference"}
    items["rb:1"]["cues"] = [dict(at=72000, key="intro", name="Intro", kind="cue", slot=None, end=None)]
    items["rb:mp3"] = {"fields": dict(Name=TITLES[0], Artist=ARTIST, TotalTime=str(SECONDS),
                                           Location=str(local), Kind="MP3")}
    order = ["rb:1","rb:2","rb:1","rb:3","rb:4","rb:5","rb:6","rb:7","rb:mp3"]
    playlists = [dict(key="rk-list-1", name="Night rides", folder=[], ids=order)]
    snapshot = dict(schema=1, folders=0, skipped_refs=0, items=items, lists=playlists)
    (p / "Imports" / "master.db").write_text(json.dumps(snapshot), encoding="utf8")
    files = {f:digest(f.read_bytes()) for f in p.rglob("*") if f.is_file()}

    stop = threading.Event()
    def finish_purchase():
        while not stop.wait(0.1):
            if (root / "event-save-more").exists():
                # Simulate a browser completing its own download, with the
                # library and Beatport dialogs both closed.
                path = extra / "new arrival.flac"
                path.write_bytes((root / "New.flac").read_bytes())
                return

    watcher = threading.Thread(target=finish_purchase)
    watcher.start()
    try:
        shots = {name:"one" for name in ("music-empty","music-folders","music-copy","music-beatport")}
        first = run_desktops(root, app, ["one"], "beatport-index", shots, timeout=210)["one"]
    finally:
        stop.set()
        watcher.join()
    assert first["copies"] == {"best":best, "code":code, "name":digest(plain.read_bytes())}
    assert first["original"] == before and first["arrival"] == arrival
    assert first["ids"][:3] == [best,code,best]
    new_one = encode(src,extra / (ARTIST + " - Blue Window.aiff"),TITLES[5],
                     "-af","volume=0.47","-c:a","pcm_s16be")
    again = run_desktops(root,app,["review"],"beatport-index",{"music-playing":"review"})["review"]
    assert again["loaded"] == best and again["newOne"] == new_one
    assert again["restart"]["progress"]["reused"] >= 7, again["restart"]
    assert again["restart"]["progress"]["compared"] == 0
    assert again["stopped"]
    assert all(digest(f.read_bytes())==expected for f,expected in files.items())
    assert not (p/"Beatport.signin").exists()
    result = dict(app=digest((app/"Selecta.exe").read_bytes()), source="Generated 20 s stereo",
                  lower_quality=before, verified_local=best, loaded=again["loaded"],
                  use_original=first["original"], via_tags=code, via_name=first["copies"]["name"],
                  unchanged=len(files), automatic_arrival=arrival, on_restart=new_one,
                  reused=again["restart"]["progress"]["reused"], repeats=[0,2],
                  review=["same tags with muted section","VIP instead of original"],
                  rerun=f"python -B Tests/music-folders.py work/fresh-folders {app_argument(app)}")
    (root/"results.json").write_text(json.dumps(result,indent=2),encoding="utf8")
    print("PASS", result["loaded"], "files unchanged",len(files))

if __name__=="__main__":
    dest = Path(sys.argv[1]).resolve()
    dest.mkdir(parents=True)
    run(dest,Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True))
