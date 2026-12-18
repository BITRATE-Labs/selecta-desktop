"""Exercise two launches in an empty lab. No existing DJ profiles are used."""
from pathlib import Path
import json
import sys
import wave
import struct
import subprocess
from room_lab import run_desktops, read, pcm, digest

root=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2]).resolve(strict=True)
root.mkdir(parents=True,exist_ok=False)
spec=read(app/"Crate"/"crate.json")
probe=root/"one"/"Input"/"Harbor.wav"
probe.parent.mkdir(parents=True)
with wave.open(str(app/"Crate"/spec[0]["path"])) as src,wave.open(str(probe),"wb") as dst:
    assert src.getframerate()==48000
    dst.setparams(src.getparams())
    dst.writeframes(b"\0"*(10224*src.getnchannels()*src.getsampwidth()))
    dst.writeframes(src.readframes(src.getnframes()))
original=digest(probe.read_bytes())
with wave.open(str(probe.parent/"Room tone.wav"),"wb") as silence:
    silence.setparams((1,2,48000,0,"NONE",""))
    silence.writeframes(bytes(48000*2*25))
pictures=["deck-defaults","grid","automatic-cues","other-key","mix","output","headphones"]
first=run_desktops(root,app,["one"],"tempo",{k:"one" for k in pictures})["one"]
assert first["loaded"]==len(first["release"])==4 and first["restore"] and first["handoff"]
assert first["key"] and all(x["phaseErrorBeats"]<.00001 for x in first["release"])
after=run_desktops(root,app,["review"],"tempo",{"saved-cues":"review"})["review"]
assert original==digest(probe.read_bytes())
cue = first["cues"]
grid = first["auto"]["grid"]
beat = 60*48000/174
assert abs(cue["phrase"] - grid - 120*beat) <= 1
assert abs(cue["bass"] - grid - 128*beat) <= 1
assert cue["bass"] == cue["otherDeck"]
assert after["restart"]["saved"] == [
    {"at":cue["phrase"],"name":"Drop phrase"},
    {"at":cue["bass"],"name":"Bass"}
]
assert first["idleAnalysis"] and first["heldWhilePlaying"] and after["minimized"]
folder=root/"one"/"Takes"/after["recording"]
manifest=read(folder/"take.json")
assert manifest["wav"] and manifest["replay"]
raw=pcm(folder/"master.wav")
assert len(raw)==manifest["frames"]*8
p0, p1 = first["previewDuringRecord"]
assert 0 < p0 < p0 + 4800 <= p1 < manifest["frames"]
preview_peak = max(abs(x) for x, in struct.iter_unpack("<f", raw[p0*8:p1*8]))
assert preview_peak == 0
# Point the independent reader at the exact four test edits.
audio=root/"Audio"
audio.mkdir()
entries=[dict(spec[0],path=str(probe),id=original,title="Harbor")]
entries.extend(dict(r,path=str(app/"Crate"/r["path"])) for r in spec[1:])
(audio/"crate.json").write_text(json.dumps(entries),encoding="utf8")
subprocess.run(["target/release/replay-check.exe",audio,folder,root/"compare.json"],check=True)
summary={
    "exe_sha256": digest((app/"Selecta.exe").read_bytes()),
    "moved":first["release"],"initialZoom":first["zoom"],"restoredWindow":first["restore"],
    "freshGrid":first["auto"],"originalUnchanged":True,
    "manualPhraseAndMemory":after["restart"]["cues"]==2,
    "cueTiming":cue,"saved":after["restart"]["saved"],"recordedPreviewPeak":preview_peak,"previewRange":[p0,p1],
    "master":after["restart"]["master"],"headphones":after["restart"]["phones"],
    "storedTab":after["restart"]["tab"],"frames":manifest["frames"],"keyHint":first["key"],
    "idleFolderAnalysis":first["idleAnalysis"],"heldWhilePlaying":first["heldWhilePlaying"],
    "minimized":after["minimized"],"wroteBoth":True,"recording":after["recording"],
}
(root/"results.json").write_text(json.dumps(summary,indent=2)+"\n",encoding="utf8")
print("PASS first load, double-click, full decks, defaults, keys, wheel, waveform release, master handoff, saved suggestions, local mix and recording")
