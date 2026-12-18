"""Compare channel RMS, held peaks and the master against a known input."""
import json
import math
from pathlib import Path
import random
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

# A short, dense 174 BPM test signal. Its transients reach full scale at
# unity without turning the peak line red. The stereo bed continues between hits.
rng = random.Random(174)
block = bytearray()
peak, energy = 0, 0
length = round(48000 * 60 / 174 * 4)
for j in range(length):
    t = j / 48000
    phase = (j * 4 / length) % 1
    bass = 0.49 * math.sin(math.tau * 50 * t)
    kick = 1.4 * math.exp(-phase*16) * math.sin(math.tau*(45*phase - 10*phase*phase))
    snare = 0.8 * rng.uniform(-1, 1) * math.exp(-phase*12) if (4*j//length) % 2 else 0
    for hz in (287, 431):
        v = round(32000 * math.tanh(1.5*(bass + kick + snare + 0.14 * math.sin(math.tau * hz*t))))
        block.extend(struct.pack("<h", v))
        peak = max(peak, abs(v))
        energy += v*v
drum_rms = math.sqrt(energy/(2*length))/32768
assert 0.95 < peak/32768 < 1 and 0.4 < drum_rms < 0.7
with wave.open(str(target / "Drums.wav"), "wb") as w:
    w.setparams((2, 2, 48000, 0, "NONE", "NONE"))
    w.writeframes(block * 16)

read = run_desktops(root,app,["one"],"meters",{"levels":"one"},timeout=40)["one"]
assert read["ok"] and read["master"]==0
for i, gain in enumerate([1,2]):
    expected_peak = max(samples)*gain/32768
    expected_rms = math.sqrt(sum(x*x for x in samples)/len(samples))*gain/32768
    assert abs(read["pre"][i]-expected_peak)<0.002,read["pre"]
    assert abs(read["rms"][i]-expected_rms)<0.01,read["rms"]
    assert abs(read["display"][i]["fill"]-(45+20*math.log10(expected_rms))/48)<0.02
assert read["display"][0]["color"]=="rgb(255, 159, 80)",read["display"]
assert read["display"][1]["color"]=="rgb(255, 87, 89)",read["display"]
report = {k:read[k] for k in ("master","pre","rms","display","drums")}
report["expected"] = {"peak":peak/32768, "rms":drum_rms}
assert len(read["drums"]) >= 40
for side,trim in enumerate([1,0.25]):
    rows = [x[side] for x in read["drums"]]
    assert max(r["peak"] for r in rows) < 45/48 + 0.001
    assert max(r["peak"] for r in rows) > (45+20*math.log10(peak/32768*trim))/48 - 0.027
    assert all(r["color"]!="rgb(255, 87, 89)" for r in rows)
    assert all(0.1 < r["fill"] < r["peak"] + 0.025 for r in rows)
    height = sum(r["fill"] for r in rows) / len(rows)
    assert abs(height - (45+20*math.log10(drum_rms*trim))/48) < 0.033, height
    print("PASS 174 BPM, trim",trim,"mean height",round(height,4),"max peak",round(max(r["peak"] for r in rows),4))
(root/"measurements.json").write_text(json.dumps(report,indent=2))
print("PASS same signal, unity and double trim. Both faders closed. Peaks",read["pre"][:2],"RMS",read["rms"][:2])
