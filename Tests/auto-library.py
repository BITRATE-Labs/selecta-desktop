"""Drive automatic collection discovery with generated music in isolated desktops."""

from pathlib import Path
import json
import math
import struct
import sys
import wave
from xml.etree import ElementTree as ET

from room_lab import run_desktops, digest


def tone(path, hz, rate):
    with wave.open(str(path), "wb") as handle:
        handle.setparams((1, 2, rate, 0, "NONE", "generated"))
        one = b"".join(
            struct.pack("<h", round(7900 * math.sin(math.tau * hz * n / rate)))
            for n in range(rate)
        )
        handle.writeframes(one * 24)


def setup(home):
    imports = home / "Imports"
    imports.mkdir(parents=True)
    files = [imports / f"Light {n}.wav" for n in range(3)]
    for f, frequency, rate in zip(files, [341, 701, 923], [44100, 48000, 48000]):
        tone(f, frequency, rate)
    xml = ET.Element("DJ_PLAYLISTS", Version="1.0.0")
    collection = ET.SubElement(xml, "COLLECTION", Entries="1")
    ET.SubElement(
        collection,
        "TRACK",
        TrackID="8",
        Name="Amber light",
        Artist="Own tones",
        AverageBpm="130",
        Location=files[2].as_uri().replace("file:///", "file://localhost/"),
    )
    ET.ElementTree(xml).write(
        imports / "rekordbox.xml", encoding="utf-8", xml_declaration=True
    )
    return files


def model(files, changed=False):
    items = {}
    # All tracks shows a file once, so every other row needs its own file.
    rows = files[0].with_name("Rows")
    rows.mkdir(exist_ok=True)
    for i in range(1, 18540):
        # Several paths can be on the same drive. Keep all examples test-owned.
        title = (
            ["A current", "After dusk", "Always"][i - 1]
            if i <= 3
            else f"Signal {i:05d}"
        )
        file = (
            files[i - 1]
            if i <= 3
            else rows / f"{i}.wav"
            if i <= 9967
            else files[0].with_name("detached.wav")
            if i <= 10021
            else ""
        )
        if 3 < i <= 9967:
            file.touch()
        fields = dict(
            Name=title,
            Artist="Night line" if changed else "Line",
            AverageBpm="174",
            PlayCount=str(i + 36 if changed else i + 18),
            Tonality="Dm",
            Location=str(file),
            Genre="Original",
            TotalTime="24",
            Album="Signal reflections",
        )
        cues = []
        if i <= 17786:
            cues.append(
                dict(
                    name="Next phrase" if changed else "Original phrase",
                    key=f"rb-cue-{i}",
                    slot=0,
                    kind="cue",
                    at=96000 if changed else 48000,
                )
            )
        if i == 1:
            cues.append(
                dict(name="Hidden point", key="rb-skip", slot=1, kind="cue", at=192000)
            )
        items["rb:" + str(i)] = dict(
            fields=fields, cues=cues, tempos=[], markers=[], issue=""
        )
    lists = [
        dict(
            key="rk-list-1",
            name="First light",
            folder=["All nights"],
            ids=["rb:1", "rb:2", "rb:1", "rb:18539"],
        )
    ]
    for n in range(2, 582):
        start = (n - 1) * 71
        length = 71 if n <= 394 else 70
        lists.append(
            dict(
                key=f"rk-list-{n}",
                name=f"Set {n:03d}",
                folder=[f"Night {n % 12 + 1:02d}"],
                ids=[f"rb:{(start + i) % 18539 + 1}" for i in range(length)],
            )
        )
    assert sum(len(s["ids"]) for s in lists) == 40997
    return dict(schema=1, folders=13, items=items, lists=lists, skipped_refs=0, smart=0)


def write_model(file, index):
    file.write_text(
        json.dumps(index, separators=(",", ":"), ensure_ascii=False), encoding="utf-8"
    )
    return digest(file.read_bytes())


def check(root, app):
    root.mkdir(parents=True)
    home = root / "one"
    files = setup(home)
    original = [digest(f.read_bytes()) for f in files]
    db = home / "Imports/master.db"
    first = write_model(db, model(files))
    reports = run_desktops(
        root, app, ["one"], "auto", {"library": "one", "connected": "one"}, timeout=170
    )
    assert digest(db.read_bytes()) == first
    assert reports["one"]["first"] == original[0]
    assert not list(home.glob("selecta-library-*"))
    second = write_model(db, model(files, True))
    review = run_desktops(
        root, app, ["review"], "auto", {"current": "review"}, timeout=170
    )
    assert digest(db.read_bytes()) == second != first
    assert [digest(f.read_bytes()) for f in files] == original
    assert not list(home.glob("selecta-library-*"))
    assert reports["one"]["first"] == review["review"]["first"]
    empty = run_desktops(root, app, ["empty"], "auto", {"empty": "empty", "devices": "empty"}, timeout=60)
    assert not (root / "empty/Rekordbox.index").exists()
    summary = dict(
        exe=digest((app / "Selecta.exe").read_bytes()),
        records=18539,
        folders=13,
        lists=581,
        references=40997,
        cues=17787,
        files=3,
        mockedReader=True,
        sourceUntouched=True,
        first=reports["one"],
        restart=review["review"],
        empty=empty["empty"],
    )
    (root / "library.json").write_text(
        json.dumps(summary, indent=2) + "\n", encoding="utf-8"
    )
    print(
        "Library, cues, playlist order, automatic changes, override and empty launch verified"
    )


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(strict=True))
