"""Test the isolated HUD, WARP readback and uninterrupted mix, with no VR session."""

from release_path import APP_PATH, app_argument
from pathlib import Path
import json
import sys
import subprocess
from room_lab import read, digest, run_desktops, pcm

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True)
if "--analyze-only" not in sys.argv[3:]:
    root.mkdir(parents=True)
    run_desktops(root,app,["one"],"monitor",{k:"one" for k in ("empty","desk","monitor","headset","pair")})
info=read(root/"one"/"monitor-one.json")
assert info["ok"] and not info["late"]
take=root/"one"/"Takes"/info["take"]
assert not (take/"output-holds.json").is_file()
subprocess.run(["target/release/replay-check.exe",str(app/"Crate"),str(take),str(take/"replayed.json")],check=True)
rebuilt=read(take/"replayed.json")
assert rebuilt["worst_absolute_sample_difference"]==0
audio=pcm(take/"master.wav")
assert len(audio)>48000*8*4 and any(audio)
assert info["graphics"]["simulated"] and info["graphics"]["active"]
assert info["last"]["pose_count"]==2 and not info["last"]["active"]
assert info["stall"]["draws"]>8 and info["stall"]["audioFrames"]>46000
result={
    "exe_sha256":digest((app/"Selecta.exe").read_bytes()),
    "openvr_sha256":digest((app/"OpenVR"/"openvr_api.dll").read_bytes()),
    "rerun":f"python -B Tests/headset.py work/another-monitor {app_argument(app)}",
    "verification":"OpenVR exports, D3D11 WARP texture write and full byte readback",
    "physical_headset":"unverified",
    "stall":info["stall"],
    "reconstructed":rebuilt,
    "pose_count":info["last"]["pose_count"],
    "master_sha256":digest(audio),
    "master_frames":len(audio)//8,
}
(root/"results.json").write_text(json.dumps(result,indent=2))
print(json.dumps(result,indent=2))
