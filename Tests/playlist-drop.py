"""Exercise the real WebView and local library with a generated read-only source."""

import json
import math
from pathlib import Path
import struct
import sys
import wave

from room_lab import digest, read, run_desktops


def check(root, app):
    folder = root / "one" / "Imports"
    folder.mkdir(parents=True)
    sources = {}
    originals = {}
    for i, title in enumerate(["Sunset", "Drift", "Meridian", "Atlas"], 1):
        path = folder / f"{title}.wav"
        rate = 48000 if i % 2 else 44100
        tone = b"".join(
            struct.pack(
                "<h", round(8192 * math.sin(math.tau * (210 + i * 40) * n / rate))
            )
            for n in range(rate)
        )
        with wave.open(str(path), "wb") as out:
            out.setparams((1, 2, rate, 0, "NONE", "generated"))
            out.writeframes(tone * 30)
        originals[path] = digest(path.read_bytes())
        sources[f"rb:{i}"] = dict(
            fields=dict(
                Name=title,
                Artist="Signal Lab",
                AverageBpm="174",
                Location=str(path),
                TotalTime="30",
                Tonality="Dm",
            )
        )
    db = folder / "master.db"

    def run(role, order, shots):
        data = dict(
            schema=1,
            folders=0,
            skipped_refs=0,
            items=sources,
            lists=[dict(key="rk-list-1", name="Night shift", folder=[], ids=order)],
        )
        db.write_text(json.dumps(data), encoding="utf-8")
        before = digest(db.read_bytes())
        report = run_desktops(
            root, app, [role], "auto-drop", dict.fromkeys(shots, role), timeout=50
        )[role]
        assert digest(db.read_bytes()) == before
        assert all(
            digest(path.read_bytes()) == original
            for path, original in originals.items()
        )
        return report

    first = run("one", ["rb:1", "rb:2", "rb:2"], ["playlist-target", "playlist-linked"])
    assert first["playing"] == originals[folder / "Meridian.wav"]
    saved = read(root / "one" / "collection.json")["catalog"]["additions"][0]
    assert saved["rows"][0]["near"] == dict(row="rb:2", nth=1, after=False)
    assert saved["rows"][1]["near"] is None
    second = run("review", ["rb:2", "rb:1", "rb:2", "rb:4"], ["playlist-restart"])
    result = dict(
        exe=digest((app / "Selecta.exe").read_bytes()),
        first=first,
        restart=second,
        generatedAudio=True,
        simulatedSource=True,
        unchangedSources=True,
    )
    (root / "playlist-drop.json").write_text(
        json.dumps(result, indent=2) + "\n", encoding="utf-8"
    )
    print(
        "Playing deck to linked playlist, closed-fader meter, numbering, reorder, refresh and removal passed"
    )


if __name__ == "__main__":
    check(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(strict=True))
