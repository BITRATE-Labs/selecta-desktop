"""Check recording decisions against known edits of original demo music.

Use one isolated app launch for the recording cases, with no real-time waits. Every
candidate has matching artist, title and duration. Only the anchor has a number.
The fixture defines expected outcomes from edits, independently of the matcher.
"""

from dataclasses import dataclass
import json
from pathlib import Path
import runpy
import struct
import sys

from release_path import APP_PATH, app_argument
from room_lab import digest, run_desktops

lab = runpy.run_path(str(Path(__file__).with_name("music-folders.py")))
encode = lab["encode"]
tracks = ["Glass Orchard", "Daybreak Wire", "Apricot Static"]


@dataclass(frozen=True)
class Case:
    name: str
    shift: int | None
    effect: str = "anull"
    kbps: int = 256
    rate: int = 44100
    second_song: bool = False
    original_filter: str = "anull"
    base: tuple[str, str] = ("mp3", "libmp3lame")
    alternative: tuple[str, str] = ("flac", "flac")


# Values are stereo frames on the app's 48 kHz clock. None means distinct edits.
cases = [
    Case("48 kHz FLAC vs 44.1 kHz MP3", 0),
    Case("192 kbps MP3 with a small gain change", 0, "volume=0.91", 192),
    Case("128 kbps MP3", 0, kbps=128),
    Case("Both files 48 kHz", 0, kbps=320, rate=48000),
    Case("20 ms of silence before the lossless file", 960, "adelay=20:all=1"),
    Case("20 ms of silence before the MP3", -960, original_filter="adelay=20:all=1"),
    Case("AAC to AIFF", 0, base=("m4a", "aac"), alternative=("aiff", "pcm_s24be")),
    Case("MP3 to Apple Lossless", 0, alternative=("m4a", "alac")),
    Case("Opus to WAV", 0, rate=48000, base=("opus", "libopus"), alternative=("wav", "pcm_s24le")),
    Case("Vorbis to FLAC", 0, base=("ogg", "libvorbis")),
    Case("Muted section", None, "volume=0:enable=between(t\\,2.4\\,3.7)"),
    Case("Right channel muted for a beat", None,
         "aeval=val(0)|if(between(t\\,4\\,4.345)\\,0\\,val(1)):c=stereo"),
    Case("Missing intro with padding at the end", None,
         "atrim=start_sample=16552,asetpts=PTS-STARTPTS,apad=pad_len=16552"),
    Case("Different outro", None, "afade=t=out:st=6:d=1.8"),
    Case("Part of the first kick removed", None,
         "atrim=start_sample=3816,asetpts=PTS-STARTPTS"),
    Case("Music drifts over time", None, "asetrate=48072,aresample=48000"),
    Case("Other track under the same tags", None, second_song=True),
    Case("Switch channels after the intro", None,
         "aeval=if(lt(t\\,4)\\,val(0)\\,val(1))|if(lt(t\\,4)\\,val(1)\\,val(0)):c=stereo"),
]


def prepare(app, profile, snapshot):
    items = snapshot["items"]
    grids = snapshot["analysis"] = {}
    # A synthetic single downbeat at 250 ms, stored separately like the
    # native library. Half of the rows use an inline marker instead.
    dat = profile / "Imports" / "share" / "analysis" / "ANLZ0000.DAT"
    dat.parent.mkdir(parents=True)
    dat.write_bytes(struct.pack(">4sII4sIIIIIHHI", b"PMAI", 12, 44,
                                b"PQTZ", 24, 32, 0, 0, 1, 1, 17400, 250))
    pairs = {}
    order = []
    for i, test in enumerate(cases):
        name, number = f"Zenith study {i+1:02d}", str(801001+i)
        path = profile / "LibraryOne" / "Tracks" / "Archive"
        local = profile / "Imports" / f"{number}_Sand Rail - {name}.{test.base[0]}"
        stem = f"unrelated filename {chr(97+i)}" if test.alternative[0] == "flac" else f"Sand Rail - {name}"
        incoming = path / f"{stem}.{test.alternative[0]}"

        def source(index):
            return app / "Crate" / f"Selecta Lab - {tracks[index % len(tracks)]}.wav"

        # Include the drop and some changes in density. The short ramps make
        # the intentionally inserted silence distinct from a chopped edge.
        def args(effect):
            base = "atrim=start=42:end=50,asetpts=PTS-STARTPTS,afade=t=in:d=0.04,afade=t=out:st=7.96:d=0.04"
            return ["-map_metadata", "-1", "-threads", "1", "-af", f"{base},{effect}"]

        anchor = encode(source(i), local, name, *args(test.original_filter),
                        "-ar", str(test.rate), "-c:a", test.base[1], "-b:a", f"{test.kbps}k")
        other = encode(source(i + int(test.second_song)), incoming, name, *args(test.effect),
                       "-ar", "48000", "-c:a", test.alternative[1])
        fields = dict(Name=name, Artist=lab["ARTIST"], TotalTime="8")
        key = "rb:remote-" + number
        items[key] = {
            "fields": dict(fields, BeatportID=number), "issue": "Beatport reference",
            "tempos": [dict(Bpm="174", Inizio="0.25", Battito="1")],
            "cues": [dict(at=72000, key="gate", name="Gate", kind="cue", slot=None, end=None),
                     dict(at=144000, key="repeat", name="Repeat", kind="loop", slot=2, end=240000)],
        }
        if i % 2:
            del items[key]["tempos"]
            grids[key] = "analysis/ANLZ0000.DAT"
        items["rb:anchor-" + number] = {"fields": dict(fields, Location=str(local), Kind=test.base[0].upper())}
        order.extend([key, "rb:anchor-" + number, key])
        pairs[number] = (test, anchor, other)
    snapshot["lists"].append(dict(key="rk-list-pairs", name="Zenith studies", folder=[], ids=order))
    return pairs


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def inspect_pair(number, test, anchor, other, catalog, entries, pairs):
    choices = catalog["beatport"]
    pick = choices["automatic"].get(number, {})
    desired = other if test.shift is not None else anchor
    forward = f"v1:{anchor}:{other}"
    reverse = f"v1:{other}:{anchor}"
    compared = forward in pairs or reverse in pairs
    offset = pairs.get(forward)
    if forward not in pairs and pairs.get(reverse) is not None:
        offset = -pairs[reverse]
    problems = []
    if not compared:
        problems.append("comparison missing")
    if pick.get("anchor") != anchor or pick.get("edit") != desired:
        problems.append("unexpected recording")
    if test.shift is None:
        if offset is not None or not pick.get("other_edits"):
            problems.append("different edit was not identified")
    elif (offset is None or abs(test.shift - offset) > 4
          or offset != pick.get("offset") or pick.get("reason") != "audio"):
        problems.append("wrong time alignment")
    # The provider's stored positions use the original number-bearing file's
    # timebase. Compare both endpoints and the actual deck's starting marks.
    shift = test.shift or 0
    chosen = pick.get("edit")
    source = catalog["linked"]["items"].get(chosen, {})
    points = {c["key"]: c for c in source.get("cues", [])}
    actual = [points.get("gate", {}).get("at"), points.get("repeat", {}).get("at"),
              points.get("repeat", {}).get("end")]
    wanted = [i + shift for i in (72000, 144000, 240000)]
    marks = entries.get(chosen, {}).get("marks", {})
    grid = marks.get("grid")
    cue = marks.get("cue")
    if any(a is None or abs(a-b) > 4 for a,b in zip(actual, wanted)):
        problems.append("imported cue or loop moved relative to the music")
    if cue is None or abs(cue-wanted[0]) > 4:
        problems.append("deck cue moved relative to the music")
    if grid is None or abs(grid-(12000+shift)) > 4 or marks.get("bpm") != 174:
        problems.append("imported downbeat did not follow the music")
    return dict(case=test.name, expected_shift_frames=test.shift, measured_shift_frames=offset,
                expected_points=wanted, projected_points=actual, stored_cue=cue, grid=grid,
                compared=compared, expected=desired, selected=pick.get("edit"),
                different_edit=pick.get("other_edits"), failures=problems)


def run(root, app):
    profile = root / "variants"
    snapshot = dict(schema=1, folders=0, skipped_refs=0, items={}, lists=[])
    inputs = prepare(app, profile, snapshot)
    (profile / "Imports" / "master.db").write_text(json.dumps(snapshot), encoding="utf8")
    originals = {f: digest(f.read_bytes()) for f in profile.rglob("*") if f.is_file()}
    checks = run_desktops(root, app, ["variants"], "beatport-index", {}, timeout=90)
    assert all(digest(f.read_bytes()) == sha for f,sha in originals.items())
    saved = read(profile / "collection.json")
    catalog = saved["catalog"]
    entries = {e["id"]: e for e in saved["entries"]}
    pairs = read(profile / "MusicIndex.json")["pairs"]
    reports = [
        inspect_pair(number, *row, catalog, entries, pairs)
        for number, row in inputs.items()
    ]
    played = checks["variants"]["shifted"]
    assert [d["number"] for d in played] == ["801005","801006"]
    for row, deck in zip(reports[4:6], played):
        # With no other deck playing a track waits at 0:00, the default choice.
        if (deck["id"] != row["expected"]
                or deck["pos"] != 0
                or abs(deck["marks"]["cue"] - row["expected_points"][0]) > 4
                or deck["marks"]["grid"] != row["grid"]):
            row["failures"].append("the prepared deck disagrees with the library")
    rejected = [r for r in reports if r["failures"]]
    result = dict(exe=digest((app / "Selecta.exe").read_bytes()),
                  source="Three original practice tracks, 8 s excerpts",
                  clock_hz=48000, pairs=reports, failed=len(rejected), paused_decks=played,
                  originals_unchanged=len(originals),
                  rerun=f"python -X utf8 -B Tests/recording-variants.py work/new-variants {app_argument(app)}")
    (root / "variants.json").write_text(json.dumps(result, indent=2), encoding="utf8")
    for row in rejected:
        print(row["case"], row["measured_shift_frames"], row["failures"])
    assert not rejected, f"{len(rejected)} incorrect decisions"
    print("PASS", len(reports), "recording pairs in one launch")


if __name__ == "__main__":
    dest = Path(sys.argv[1]).resolve()
    dest.mkdir(parents=True)
    run(dest, Path(sys.argv[2] if len(sys.argv)>2 else APP_PATH).resolve(strict=True))
