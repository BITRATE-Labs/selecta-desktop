"""Exercise the portable update path with a disposable key and a real ZIP.
No test manifest can launch an arbitrary program. Only this script starts a
candidate whose full directory has been compared with the packaged app.
"""
from release_path import APP_PATH, app_argument
from pathlib import Path
import hashlib,json,sys,subprocess
from room_lab import read,run_desktops

def hash_file(path):
    with path.open('rb') as fp:
        return hashlib.file_digest(fp,"sha256").hexdigest()

root=Path(sys.argv[1]).resolve()
app=Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True)
release=Path(sys.argv[3]).resolve(strict=True) if len(sys.argv)>3 else app.parent
root.mkdir(parents=True)
profile=root/"one"
profile.mkdir()
fixture=profile/"Fixtures"
subprocess.run(["node","Scripts/release-feed.mjs","--fixture",str(release),str(fixture)],check=True)
envelope=read(fixture/"channel.json")
payload=json.loads(envelope["payload"])
assert payload["archive"]==hash_file(release/"Selecta-win-x64.zip")
assert payload["index"]==hash_file(app/"SHA256SUMS.txt")
marker=profile/"test-take.txt"
marker.write_text("Do not change this")
first=run_desktops(root,app,["one"],"updates",{"available":"one","ready":"one"},timeout=130)["one"]
versions=profile/"Versions"
pending=versions/"pending.json"
assert read(pending)==envelope and first["canceled"] and first["ready"]["pending"]
staged=versions/payload["archive"]
files=["SHA256SUMS.txt",* [row[66:] for row in (app/"SHA256SUMS.txt").read_text().splitlines()]]
assert set(files)=={f.relative_to(staged).as_posix() for f in staged.rglob("*") if f.is_file()}
for file in files:
    assert hash_file(staged/file)==hash_file(app/file),file
assert not (staged/"Data").exists()
second=run_desktops(root,staged,["review"],"updates",{"installed":"review"},timeout=65)["review"]
assert first["ok"] and second["ok"]
assert marker.read_text()=="Do not change this" and not (staged/"Data").exists()
assert read(profile/"updates.json")=="off" and not pending.exists()
assert second["final"]["current"]==payload["release"] and second["final"]["update"] is None
results={
    "exe_sha256":hash_file(app/"Selecta.exe"),
    "zip_sha256":payload["archive"],
    "rerun":f"python -B Tests/updates.py work/another-update {app_argument(app)}",
    "release":payload["release"],
    "simulatedFrom":first["startup"]["current"]["app"],
    "fixture":True,"local_signature":"Ed25519","prepared":True,
    "canceled":True,"disabled":True,"matched":len(files),"staged_exe_started":True,
    "profile_kept":True,"photos":{n:hash_file(root/(n+".png")) for n in ("available","ready","installed")}
}
(root/"results.json").write_text(json.dumps(results,indent=2))
print("Verified",len(files),"package members. Staged, canceled, staged again, opened the verified copy, disabled updates.")
