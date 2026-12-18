"""Run from the project root. Requires Python 3, ffmpeg and the unpacked Windows app.
python -X utf8 -B Tests/beatport-scale.py work/new-scale work/candidate/Selecta
All audio is generated. The online service runs as an offline simulation.
"""

import json
import math
import struct
import sys
import time
import wave
from pathlib import Path

import beatport as lab
from release_path import app_argument

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2]).resolve(strict=True)
root.mkdir(parents=True)
profile = root / "one"
expected = lab.prepare(profile)
db = profile / "Imports" / "master.db"
catalog = json.loads(db.read_text(encoding="utf-8"))
original = catalog["items"]
lists = catalog["lists"]
catalog["folders"] = 13
folder = profile / "Original loops"
folder.mkdir()
tones = [
    b"".join(
        struct.pack("<h", round(3000 * math.sin(math.tau * (140 + 20 * i) * n / 16000)))
        for n in range(16000)
    )
    for i in range(23)
]


def tone(path, i):
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, 16000, 0, "NONE", ""))
        out.writeframes(struct.pack("<h", i) + tones[i % len(tones)][2:])


# A six-digit catalog number in the initial set and seven digits in the expansion.
providers, nonproviders = [], []
for i in range(6425):
    number = 7000000 + i
    title = f"Zinc {i + 1:04d}"
    meta = dict(
        Name=title,
        Artist=lab.artists[i % 5],
        Tonality=f"{i % 12 + 1}A",
        TotalTime="1",
        AverageBpm="174",
    )
    key = "rb:" + str(20000 + i)
    providers.append(key)
    original[key] = {
        "fields": dict(meta, BeatportID=str(number), Kind="Streaming"),
        "issue": "No local file",
    }
    if i < 130:
        alias = "rb:" + str(50000 + i)
        providers.append(alias)
        original[alias] = original[key].copy()
    if i < 5024 + 149:
        if i >= 5024:
            meta["Name"] += " (Other Edit)"
        path = folder / f"{number}_{meta['Name']}.wav"
        tone(path, i)
        row = "rb:" + str(30000 + i)
        nonproviders.append(row)
        original[row] = {"fields": dict(meta, Location=str(path), Kind="WAV")}
while len(original) < 18556:
    i = len(original)
    key = "rb:" + str(100000 + i)
    path = folder / f"Zodiac {i}.wav"
    tone(path, i)
    nonproviders.append(key)
    original[key] = {
        "fields": dict(
            Name=f"Zodiac {i}",
            Artist="Local sample",
            Location=str(path),
            Kind="WAV",
            TotalTime="1",
            AverageBpm="174",
        )
    }
for index, (key, row) in enumerate(original.items()):
    if index < 17794:
        row["cues"] = [
            dict(name="Pulse", key="rb-cue-" + str(index), slot=0, kind="cue", at=12000)
        ]


def extend(rows, count, slots):
    start = 0
    for n in range(count):
        size = slots // count + int(n < slots % count)
        ids = [rows[(start + i) % len(rows)] for i in range(size)]
        start += size
        idx = len(lists) + 1
        lists.append(
            dict(
                key=f"rk-list-{idx}",
                name=f"Zinc set {idx:03d}",
                folder=[f"Zinc {idx % 13 + 1:02d}"],
                ids=ids,
            )
        )
    assert start == slots


extend(providers, 347, 13723 - 5)
extend(nonproviders, 235, 41037 - 13723)
provider_keys = {key for key, row in original.items() if "BeatportID" in row["fields"]}
counts = dict(
    rows=len(original),
    cues=sum(len(s.get("cues", [])) for s in original.values()),
    playlists=len(lists),
    slots=sum(len(s["ids"]) for s in lists),
    provider_rows=len(provider_keys),
    provider_tracks=len({original[k]["fields"]["BeatportID"] for k in provider_keys}),
    provider_playlists=sum(bool(set(s["ids"]) & provider_keys) for s in lists),
    provider_slots=sum(k in provider_keys for s in lists for k in s["ids"]),
)
assert list(counts.values()) == [18556, 17794, 583, 41037, 6575, 6445, 348, 13723]
db.write_text(json.dumps(catalog), encoding="utf-8")
before = lab.digest(db.read_bytes())
print("Generated", counts, flush=True)
shots = {
    k: "one"
    for k in (
        "bp-library",
        "bp-review",
        "bp-small",
        "bp-options",
        "bp-different",
        "bp-listen",
        "bp-search",
        "bp-list",
        "bp-queue",
        "bp-settings",
        "bp-purchases",
        "bp-local-link",
        "bp-saved",
    )
}
t0 = time.monotonic()
first = lab.run_desktops(root, app, ["one"], "beatport", shots, timeout=240)["one"]
t1 = time.monotonic()
again = lab.run_desktops(
    root, app, ["review"], "beatport", {"bp-restart": "review","bp-direct":"review"}, timeout=140
)["review"]
t2 = time.monotonic()
assert lab.digest(db.read_bytes()) == before
assert first["index"]["tracks"] == again["index"]["tracks"] == counts["provider_tracks"]
assert first["index"]["playlists"] == again["index"]["playlists"] == counts["playlists"]
assert [first["index"][key] for key in ("matched", "review", "missing")] == [
    5030,
    150,
    1265,
], first["index"]
assert first["manual"] == expected["manual"]
assert first["suggested"] == expected["hint1"]
assert first["audition"]["start"] == 8 * 48000 and first["audition"]["at"] >= 9 * 48000
assert first["folder"] == again["folder"] == expected["100013"]
assert first["tagged"] == again["tagged"] == expected["100014"]
assert first["purchase"] == again["purchase"] == expected["100009"] and again["stoppedWatching"]
assert again["direct"] == {"native":expected["100001"],"purchase":expected["100009"],"fullIgnored":True,"starts":[1,1,1,0]}
assert first["playlist"] == again["playlist"] and len(first["playlist"]) == 5
assert first["playlist"][1:4] == [
    expected["100002"],
    expected["100003"],
    expected["100002"],
]
assert again["played"] == [expected["100002"], expected["100001"], expected["100003"]]
assert sorted(
    lab.digest(f.read_bytes()) for f in (profile / "Music" / "Beatport").iterdir()
) == sorted(first["playlist"][1:3])
assert not (profile / "Beatport.signin").exists()
# About 150 account playlists and 11,000 slots through the background sync.
(root / "sync-scale").mkdir()
account_sync = lab.verify_sync(root / "sync-scale", app, 152, 11000)
summary = dict(
    account_sync=account_sync,
    exe_sha256=lab.digest((app / "Selecta.exe").read_bytes()),
    rerun=f"python -X utf8 -B Tests/beatport-scale.py work/another-large-library {app_argument(app)}",
    generated=counts,
    first=first["index"],
    audition=first["audition"],
    restored=again["index"],
    fixture="Isolated local catalog and original generated recordings. Offline account and service simulator.",
    session_seconds_including_qa_pauses_and_screenshots=[
        round(t1 - t0, 2),
        round(t2 - t1, 2),
    ],
    source_index_unchanged=True,
    persisted_folder_matches=2,
    direct_load=again["direct"],
    offline_lists=first["offlineLists"],
    offline_links=first["links"],
    browser_purchase=first["purchase"],
    watch_stopped=again["stoppedWatching"],
    saved_occurrences=5,
    files_downloaded_from_simulator=2,
    verified_ids_played_after_restart=again["played"],
)
(root / "size-test.json").write_text(
    json.dumps(summary, indent=2) + "\n", encoding="utf-8"
)
print("PASS", summary)
