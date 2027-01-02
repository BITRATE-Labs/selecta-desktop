"""Transfer leadership while playing on separate Windows desks. Never uses a live profile."""

from release_path import APP_PATH, app_argument
import json
import pathlib
import subprocess
import sys
from room_lab import digest, pcm, read, run_desktops, same_audio

Path = pathlib.Path
root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
    strict=True
)
names = ["one", "two", "three", "four", "five"]
shots = {
    "actions": "one",
    "accept": "three",
    "room": "one",
    "recording": "one",
    "leave": "one",
    "vote": "two",
    "removed": "five",
}
extra = "--extra-buffer" in sys.argv
if extra:
    shots["buffer"] = "one"
if "--analyze-only" in sys.argv:
    reports = {k: read(root / k / ("roles-" + k + ".json")) for k in names}
else:
    root.mkdir(parents=True, exist_ok=False)
    if extra:
        (root / "event-extra").touch()
    reports = run_desktops(root, app, names, "roles", shots)

cuts = reports["two"]["cuts"]
assert len(cuts) == 3 and cuts[0] < cuts[1] < cuts[2]
leaders = ["dj-1", "dj-3", "dj-2", "dj-3"]
waves = {}
for i, n in enumerate(names):
    r = reports[n]
    assert (
        r["ok"] and r["bufferMs"] == (40 if extra else 20)
        and r["role"] == "dj-" + str(i + 1)
        and bool(r.get("removed")) == (i >= 3)
    )
    assert r["starts"] == [1, 1, 1, 1] and not any(
        r["timing"][k] for k in ("misses", "during", "late", "reconnects")
    ), r["timing"]
    assert r["cuts"] == cuts[: [1, 3, 3, 2, 0][i]]
    take = root / n / "Takes" / r["take"]
    assert not (take / "output-holds.json").exists(), n
    book = read(take / "room.json")
    assert "selecta2/" not in json.dumps(book) and "127.0.0.1" not in json.dumps(book)
    meta = read(take / "take.json")
    assert meta["actor"] == r["role"] and meta["room_frame"] == book["origin"]
    assert "judge" not in meta and "references" not in book
    t = book["origin"]
    waves[n] = t, pcm(take / "master.wav")
    if i != 4:
        assert [s for _, s in book["leaders"]] == leaders[: 1 + len(r["cuts"])], book
        assert [at + t for at, _ in book["leaders"][1:]] == r["cuts"]
    print(n, t, len(waves[n][1]) // 8, book["leaders"], r["timing"], flush=True)


# One DJ saved replay alone, WAV alone, then both during the same performance.
# Inspect each independent writer. No matching, phase shift or sound search.
home = root / "four" / "Takes"
single = {}
for kind in ["replayOnly", "wavOnly"]:
    folder = home / reports["four"][kind]
    meta = read(folder / "take.json")
    replay = kind == "replayOnly"
    assert (
        meta["actor"] == "dj-4" and meta["replay"] == replay and meta["wav"] != replay
    )
    assert (folder / "master.wav").is_file() != replay
    assert (folder / "moves.jsonl.gz").is_file() == replay and (
        folder / "room.json"
    ).is_file() == replay
    assert not (folder / "output-holds.json").exists()
    single[kind] = meta
    if not replay:
        sound = pcm(folder / "master.wav")
        assert meta["frames"] > 48000 and len(sound) == meta["frames"] * 8
        for desk in names[:3]:
            origin, master = waves[desk]
            at = (meta["room_frame"] - origin) * 8
            assert at > 0 and master[at : at + len(sound)] == sound and any(sound), desk
a, b = single["replayOnly"], single["wavOnly"]
assert (
    a["room_frame"] + a["frames"] <= b["room_frame"]
    and b["room_frame"] + b["frames"] <= waves["four"][0]
)


def span(voices):
    return same_audio({n: waves[n] for n in voices})


ranges = {
    "first": span(names[:4]),
    "all_changes": span(names[1:3]),
    "after_creator_quit": span(names[1:4]),
    "late_arrival": span(names[1:]),
}
for label, jumps in [
    ("first", cuts[:1]),
    ("all_changes", cuts),
    ("after_creator_quit", cuts[1:2]),
]:
    w = ranges[label]
    assert all(w["start"] < p < w["start"] + w["frames"] for p in jumps)
assert (
    waves["one"][0] + len(waves["one"][1]) // 8 < cuts[1]
    and ranges["late_arrival"]["start"] > cuts[1]
)
subprocess.run(["node", "Tests/membership.mjs", str(root), str(app)], check=True)
result = {
    "exe_sha256": digest((app / "Selecta.exe").read_bytes()),
    "clock_sha256": digest((app / "SelectaClock.exe").read_bytes()),
    "participants": 5,
    "buffer_ms": 40 if extra else 20,
    "delays_ms": [13, 47, 5, 9, 11],
    "creator_process_exited": (root / "event-first-exited").is_file(),
    "clock_handoffs": cuts,
    "leadership": leaders,
    "independent": single,
    "common_master": ranges,
    "checks": {n: v["timing"] for n, v in reports.items()},
    "starts": {n: v["starts"] for n, v in reports.items()},
    "oracle": read(root / "mix.json"),
    "rerun": f"python -B Tests/membership.py work/another-new-profile {app_argument(app)}" + (" --extra-buffer" if extra else ""),
}
assert result["creator_process_exited"]
(root / "results.json").write_text(json.dumps(result, indent=2))
print(json.dumps(result, indent=2))
