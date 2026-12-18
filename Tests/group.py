"""Run the Selecta Group workflow on isolated packaged profiles, offline."""

from release_path import APP_PATH, app_argument
import copy
import json
import math
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import wave

from room_lab import digest, read, run_desktops


def write(folder, name, value):
    (folder / (name + ".json")).write_text(json.dumps(value), encoding="utf-8")


def synthesize(folder):
    folder.mkdir()
    frames = bytearray()
    for i in range(6 * 48000):
        t = i / 48000
        a = 18500 * math.exp(-7 * (t % 0.5))
        hz = [392, 587, 466, 698][int(t * 2) % 4]
        frames.extend(
            struct.pack(
                "<hh", *(round(a * math.sin(2 * math.pi * f * t)) for f in (hz, hz * 2))
            )
        )
    with wave.open(str(folder / "chimes.wav"), "wb") as stream:
        stream.setparams((2, 2, 48000, 0, "NONE", ""))
        stream.writeframes(frames)
    subprocess.run(["node", "Tests/selecta/vault-vector.mjs", str(folder)], check=True)


def prepare(role, root, sample, vector):
    dest = root / role / "Fixtures"
    dest.mkdir(parents=True)
    access = read(vector / "access.json")
    assert not access.get("url") or access["url"].startswith(
        "https://fixture.invalid/"
    ), "only offline synthetic vectors"
    for name in ("access.json", "ciphertext.bin"):
        shutil.copyfile(vector / name, dest / name)
    raw = (vector / "chimes.wav").read_bytes()
    assert len(raw) == access["sizeBytes"] and digest(raw) == access["fileSha"]
    groups, page, view = (
        copy.deepcopy(sample[key]) for key in ("groups", "sets", "view")
    )
    groups["page"][0]["groupId"] = page["page"][0]["groupId"] = view["groupId"] = (
        "test-group"
    )
    page["page"][0]["id"] = view["id"] = "test-list"
    page["page"][0]["itemCount"] = view["itemCount"] = 3
    row = view["items"][0]
    row.update(fileSha=digest(raw), sizeBytes=len(raw))
    view["items"].append(dict(row, position=1, entryId="repeat"))
    view["items"].append(
        dict(
            sample["removed"]["items"][0],
            position=2,
            entryId="withdrawn",
            groupEntryId="old-version",
        )
    )
    write(dest, "groups", groups)
    write(dest, "group-page", page)
    write(dest, "group-set", view)
    if role == "damaged":
        with (dest / "ciphertext.bin").open("r+b") as f:
            f.seek(-4, 2)
            x = f.read(1)[0]
            f.seek(-1, 1)
            f.write(bytes([x ^ 1]))
    if role == "revoked":
        view["items"][0] = sample["removed"]["items"][0]
        write(dest, "after-download", view)
    return digest(raw)


def verify(root, app, vector):
    sample = read(Path("Tests/selecta/group-synthetic.json"))
    for role in ("one", "damaged", "revoked"):
        sha = prepare(role, root, sample, vector)
    photos = {"group-preview": "one", "group-ready": "one"}
    good = run_desktops(root, app, ["one"], "group", photos)["one"]
    saved = run_desktops(root, app, ["review"], "group", {})["review"]
    assert good["playlist"] == saved["playlist"] == [sha, sha]
    assert saved["offlineFrames"] == 6 * 48000
    audio = list((root / "one" / "Selecta").iterdir())
    assert len(audio) == 1 and digest(audio[0].read_bytes()) == sha
    bad = run_desktops(root, app, ["damaged", "revoked"], "group", {})
    assert sorted(bad) == ["damaged", "revoked"]
    for name, result in bad.items():
        assert result["blocked"] and not list((root / name / "Selecta").glob("*"))
    for name in ("one", *bad):
        path = root / name / "collection.json"
        data = path.read_text(encoding="utf-8") if path.exists() else ""
        assert not any(
            word in data
            for word in [
                "blobSecret",
                "chunkTags",
                "memberKey",
                read(vector / "access.json")["blobSecret"],
            ]
        )
        assert (sha in data) == (name == "one")
    write(
        root,
        "group-results",
        {
            "exe_sha256": digest((app / "Selecta.exe").read_bytes()),
            "rerun": f"python -B Tests/group.py work/another-group {app_argument(app)}",
            "input": "external synthetic SDK vector"
            if len(sys.argv) > 3
            else "local synthetic vector",
            "local_private_file": sha,
            "playlist": good["playlist"],
            "offline_frames": saved["offlineFrames"],
            "copies": len(audio),
            "blocked": sorted(bad),
            "photos": {
                name: digest((root / (name + ".png")).read_bytes()) for name in photos
            },
        },
    )
    print(
        "One private file for two occurrences. Reloaded offline. Corruption and same-revision withdrawal blocked."
    )


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    root.mkdir(parents=True)
    app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
        strict=True
    )
    vector = (
        Path(sys.argv[3]).resolve(strict=True) if len(sys.argv) > 3 else root / "vector"
    )
    if len(sys.argv) <= 3:
        synthesize(vector)
    verify(root, app, vector)
