"""Compare channel RMS, held peaks and the master against a known input."""
import json
import math
from pathlib import Path
import struct
import sys
import wave
from room_lab import run_desktops

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2]).resolve(strict=True)
target = root / "one" / "Input"
target.mkdir(parents=True)
with wave.open(str(target / "Reference.wav"), "wb") as w:
    w.setparams((2, 2, 48000, 0, "NONE", "NONE"))
    # A period divides the engine block. Deliberately loud but below full scale.
    samples = [round(0.98*32768*math.sin(math.tau*j/48)) for j in range(48)]
    w.writeframes(b"".join(struct.pack("<hh",v,v) for v in samples) * 24000)

read = run_desktops(root,app,["one"],"meters",{"levels":"one"},timeout=40)["one"]
assert read["ok"] and read["master"]==0
for i, gain in enumerate([1,2]):
    expected_peak = max(samples)*gain/32768
    expected_rms = math.sqrt(sum(x*x for x in samples)/len(samples))*gain/32768
    assert abs(read["pre"][i]-expected_peak)<0.002,read["pre"]
    assert abs(read["rms"][i]-expected_rms)<0.01,read["rms"]
    assert abs(read["display"][i]["fill"]-(0.8+(0.52/24 if i==0 else 1/30)*20*math.log10(expected_rms)))<0.04
assert read["display"][0]["color"]=="rgb(255, 224, 144)",read["display"]
assert read["display"][1]["color"]=="rgb(255, 87, 89)",read["display"]
(root/"measurements.json").write_text(json.dumps({k:read[k] for k in ("master","pre","rms","display")},indent=2))
print("PASS same signal, unity and double trim. Both faders closed. Peaks",read["pre"][:2],"RMS",read["rms"][:2])
