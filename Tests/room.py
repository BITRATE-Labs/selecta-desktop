"""Play four original edits from mutually disjoint profiles in the packaged app."""

from release_path import APP_PATH, app_argument
import json
from pathlib import Path
import subprocess
import sys
from pressure import check_load, under_load
from room_lab import digest, pcm, read, run_desktops, same_audio

root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
    strict=True
)
if sys.argv[3:] not in ([], ["--loaded"]):
    raise SystemExit("Expected a new output folder, app directory and optional --loaded")
loaded = sys.argv[3:] == ["--loaded"]
root.mkdir(parents=True, exist_ok=False)


names = ["one", "two", "three", "four"]
crate = read(app / "Crate" / "crate.json")
formats = [("aiff", "pcm_s24be"), ("flac", "flac"), ("m4a", "aac"), ("webm", "libopus")]
inputs = {}
for i, role in enumerate(names):
    ext, codec = formats[i]
    folder = root / role / "Input"
    folder.mkdir(parents=True)
    if role == "four":
        folder = folder / "Nested"
        folder.mkdir()
    dest = folder / ("Same title." + ext)
    source = app / "Crate" / crate[i]["path"]
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-i",
            str(source),
            "-t",
            "30",
            "-map_metadata",
            "-1",
            *(["-write_id3v2", "1"] if ext == "aiff" else []),
            "-metadata",
            "BPM=174",
            "-metadata",
            "INITIALKEY=Dm",
            "-metadata",
            "title=Same title",
            "-metadata",
            "artist=Signal " + role,
            "-ar",
            "44100" if i % 2 == 0 else "48000",
            "-c:a",
            codec,
            str(dest),
        ],
        check=True,
    )
    if role == "four":
        (folder.parent / "After hours.m3u8").write_text(
            "#EXTM3U\nNested/Same title.webm\n" + str(dest) + "\n../outside.wav\n",
            encoding="utf-8-sig",
        )
    inputs[role] = (dest, digest(dest.read_bytes()))
ids = [v[1] for v in inputs.values()]
assert len(set(ids)) == 4


def run(roles):
    shots = (
        {"folder": "four", "restored": "two", "picture": "one", "passMenu": "one", "passChoice": "four"}
        if "one" in roles
        else {}
    )
    return run_desktops(root, app, roles, "circle", shots)


if loaded:
    reports = under_load(
        root, app,
        lambda: run(names),
        lambda sessions: [
            root / who / "Takes" / trial["take"] / "master.wav"
            for who, trial in sessions.items()
        ],
    )
else:
    reports = run(names)
assert reports["four"]["playlist"] == [ids[3], ids[3]]


waves = {}
for name, r in reports.items():
    assert r["id"] == inputs[name][1]
    assert r["starts"] == [1, 1, 1, 1] and r["edits"] == ids
    assert r["misses"] == 0 and r["late"] == 0 and r["duringPlay"] == 0, (
        name,
        r.get("waits"),
    )
    take = root / name / "Takes" / r["take"]
    assert not (take / "output-holds.json").exists(), (
        "Output held during capture on " + name
    )
    book = read(take / "room.json")
    assert set(ids) <= {t["id"] for t in book["tracks"]}
    # The first DJ approved a private load without opting into sharing tags.
    tracks = {t["id"]: t for t in book["tracks"]}
    private = tracks[ids[0]]
    assert private["masked"] and (private["title"], private["artist"], private["key"]) == (
        "Private track", "", "Dm"
    ), private
    assert "Signal one" not in json.dumps(book)
    for i in range(1, len(names)):
        shared = tracks[ids[i]]
        assert not shared.get("masked") and (shared["title"], shared["artist"]) == (
            "Same title", "Signal " + names[i]
        ), shared
    assert {t["name"] for t in book["people"]} == set(names)
    assert "selecta2/" not in json.dumps(book) and "Input" not in json.dumps(book)
    info = read(take / "take.json")
    assert info["actor"] == r["role"] and info["room_frame"] == book["origin"]
    waves[name] = (book["origin"], pcm(take / "master.wav"))
    original = inputs[name][0]
    assert digest(original.read_bytes()) == inputs[name][1]
    data = read(root / name / "collection.json")
    assert not ({t["id"] for t in data["entries"]} & (set(ids) - {inputs[name][1]}))
    if name == "one":
        aiff = next(t for t in data["entries"] if t["id"] == ids[0])
        assert aiff["tagged"] and aiff["marks"]["bpm"] == 174
    else:
        assert r["independentClock"]
    print(
        name,
        "clock",
        waves[name][0],
        "gaps",
        r["gaps"],
        "late",
        r["late"],
        "misses",
        r["misses"],
    )
assert (
    reports["one"]["privateProtected"]
    and reports["two"]["hover"]
    and reports["four"]["reconnected"] == 1
)


# Cross-check all four recordings. A declined request cannot transfer the
# deck. An accepted one must use the new request, without restarting the edit.
leader = reports["one"]["role"]
target = reports["four"]["role"]
steps = [
    ("offer", leader, leader, target),
    ("decline", target, leader, None),
    ("offer", leader, leader, target),
    ("claim", target, target, None),
]
handoff_frames = {}
stop_frames = {}
for name, report in reports.items():
    log = root / name / "Takes" / report["take"] / "moves.jsonl"
    moves = [json.loads(line) for line in log.read_text(encoding="utf8").splitlines()]
    passes = [ev for ev in moves if ev["change"]["op"] in {"offer", "decline", "claim"}]
    pauses = [ev for ev in moves if ev["change"]["op"] == "pause"]
    assert sorted(ev["change"]["side"] for ev in pauses) == [0, 3], name
    assert all(ev["who"] == target for ev in pauses)
    assert pauses[0]["at"] == pauses[1]["at"] > passes[-1]["at"], name
    stop_frames[name] = pauses[0]["at"] + waves[name][0]
    frames = []
    for n, (ev, step) in enumerate(zip(passes, steps, strict=True)):
        c = ev["change"]
        deck = ev["board"]["decks"][0]
        assert (c["op"], ev["who"], deck["owner"], deck.get("recipient")) == step
        assert c["side"] == 0 and c["id"] == deck["id"] == ids[0]
        assert c["rev"] == deck["rev"] == passes[0]["change"]["rev"]
        assert c.get("pass_id", 0) == n and deck["pass_id"] == n + 1
        assert deck["playing"] and deck["starts"] == 1
        frames.append(ev["at"] + waves[name][0])
    handoff_frames[name] = frames
assert all(f == handoff_frames["one"] for f in handoff_frames.values())
assert len(set(stop_frames.values())) == 1, stop_frames

common = same_audio(waves)
early = same_audio({name: waves[name] for name in names[:3]})
origin, out = waves["two"]
timeline = root / "two" / "Takes" / reports["two"]["take"]
events = [
    json.loads(v)
    for v in (timeline / "moves.jsonl").read_text(encoding="utf8").splitlines()
]
kicks = [ev for ev in events if ev["change"]["op"] == "play"]
assert len(kicks) == 4
first = kicks[0]["at"]
opened = next(
    ev["at"]
    for ev in events
    if ev["change"]["op"] == "fader"
    and ev["change"]["side"] == 1
    and ev["change"]["value"] > 0
)
assert kicks[0]["change"]["side"] == 1 and opened - first > 12000
assert not any(out[: 8 * opened]), "Cue leaked onto master"
assert any(out[8 * opened : 8 * (opened + 960)]), "Missing first audible attack"
review = run(["review"])["review"]
assert review["favorite"] and review["masterPlayback"] and review["missingRetryRefused"]
assert (root / "one" / "Exports" / (reports["one"]["take"] + ".room.json")).exists()
subprocess.run(["node", "Tests/room-audio.mjs", str(root), str(app)], check=True)
result = {
    "exe_sha256": digest((app / "Selecta.exe").read_bytes()),
    "clock_sha256": digest((app / "SelectaClock.exe").read_bytes()),
    "participants": 4,
    "audio": formats,
    "common_master": common,
    "including_first_play": early,
    "m3u8": True,
    "presses": len(kicks),
    "handoff_frames": handoff_frames,
    "stop_frames": stop_frames,
    "cue_only_frames": opened - first,
    "reconnects": 1,
    "delays_ms": [1, 13, 5, 8],
    "protected": True,
    "replay_after_restart": True,
    "waits": [reports[n]["waits"] for n in names],
    "holds": [reports[n]["gaps"] for n in names],
    "late": [reports[n]["late"] for n in names],
    "rerun": f"python -B Tests/room.py work/another-clean-profile {app_argument(app)}",
}
if loaded:
    result["load"] = read(root / "load.json")
    check_load(result["load"], result["exe_sha256"])
    result["rerun"] += " --loaded"
(root / "results.json").write_text(json.dumps(result, indent=2))
print(json.dumps(result, indent=2))
