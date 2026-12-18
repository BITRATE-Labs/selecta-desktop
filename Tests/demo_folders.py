"""Build a test installation containing only one DJ's local music."""

import hashlib
import json
import shutil


def split_crate(app, folder, role):
    crate = folder / "Crate"
    crate.mkdir(parents=True, exist_ok=False)
    songs = json.loads((app / "Crate" / "crate.json").read_text(encoding="utf8"))[
        int(role == "friend") :: 2
    ]
    assert len(songs) == 2
    (crate / "crate.json").write_text(json.dumps(songs), encoding="utf8")
    for item in songs:
        target = crate / item["path"]
        assert target.parent == crate
        shutil.copyfile(app / "Crate" / item["path"], target)
        assert hashlib.sha256(target.read_bytes()).hexdigest() == item["id"]
    for name in ["Selecta.exe", "SelectaClock.exe"]:
        shutil.copyfile(app / name, folder / name)
        assert (
            hashlib.sha256((app / name).read_bytes()).digest()
            == hashlib.sha256((folder / name).read_bytes()).digest()
        )
    return folder
