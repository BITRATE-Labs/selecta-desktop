"""Drive the desktop with original audio and a completely offline service."""
import json
import math
from pathlib import Path
import struct
import subprocess
import sys
import wave

from release_path import APP_PATH, app_argument
from room_lab import digest, read, run_desktops


def write(folder, key, data):
    (folder / (str(key) + ".json")).write_text(json.dumps(data), encoding="utf-8")


def render(path, number, seconds=24):
    # A different harmonic pair in each file, including alternate edits.
    hz = 170 + number % 73 * 5
    bar = bytearray()
    for i in range(48000):
        a = i * 2 * math.pi * hz / 48000
        envelope = 0.3 + 0.7 * math.exp(-7 * ((i / 48000) % 0.5))
        bar.extend(struct.pack("<h", round(13300 * envelope * (math.sin(a) + 0.41 * math.sin(3 * a)))))
    with wave.open(str(path), "wb") as stream:
        stream.setparams((1, 2, 48000, 0, "NONE", ""))
        stream.writeframes(bar * seconds)
    return digest(path.read_bytes())


def encoded(folder, number, ext, tag=None, **tags):
    source = folder / f"{number}.wav"
    render(source,number)
    out = source.with_suffix("." + ext)
    codec = ["-ar", "48000", "-c:a", "flac"] if ext=="flac" else ["-ar","44100","-c:a","aac","-b:a","256k"]
    metadata = [item for k,v in tags.items() for item in ("-metadata", f"{k}={v}")]
    subprocess.run(["ffmpeg","-v","error","-nostdin","-i",str(source),"-ac","2",*codec,"-metadata",f"BEATPORT_TRACK_ID={tag or number}",*metadata,str(out)],check=True)
    return digest(out.read_bytes())


names = [
    "Amber Relay", "Bluebird", "Copper Fields", "Dusk Patrol", "Electric Current",
    "Fine Line", "Glass Harbor", "Halogen", "Inside Out", "Jetstream", "Kestrel",
    "Lighthouse", "Mirror Lake", "Night Route", "On The Turn", "Pulse Check", "Quiet Hours",
    "Rain Shadow", "Slow Motion", "Top Floor",
]
artists = ["Turn Seven", "River", "Glass Dial", "Selecta Lab", "Side Garden"]


def prepare(profile):
    dest = profile / "Fixtures" / "Beatport"
    imports = profile / "Imports"
    dest.mkdir(parents=True)
    imports.mkdir()
    downloads = profile / "Downloads"
    downloads.mkdir()
    tracks, items = {}, {}
    expected = {"manual": render(imports / "copy.wav", 911)}
    inbox = profile / "Purchases"
    inbox.mkdir()
    expected["100009"] = render(inbox / "100009_Side Garden - Inside Out.wav", 100009)
    render(inbox / "20260101_picnic.wav", 951)
    (inbox / "100010_Turn Seven - Jetstream.wav.crdownload").write_bytes(b"unfinished")
    expected["100013"] = render(downloads / "100013_Selecta Lab - Mirror Lake.wav", 100013)
    render(downloads / "100017_Glass Dial - Quiet Hours (Re-edit).wav", 919)
    render(downloads / "unrelated.wav", 505)
    # No filename ID. Check that a tag alone can identify this exact copy
    # and that an incomplete download can never enter a folder import.
    expected["100014"] = encoded(dest, 100014, "flac")
    (dest / "100014.flac").rename(downloads / "Side Garden - Night Route.flac")
    (downloads / ".selecta-receiving-test.flac").write_bytes((downloads / "Side Garden - Night Route.flac").read_bytes())
    for i, name in enumerate(names, 1):
        n = 100000 + i
        artist = artists[i % len(artists)]
        key = i % 10 + 1
        track = {"id": n, "name": name, "mix_name": "Original Mix", "artists": [{"name": artist}], "length_ms": 24000, "bpm": 174, "key": {"camelot_number": key, "camelot_letter": "A"}}
        tracks[i] = track
        write(dest, f"track-{n}", track)
        meta = {"Name": name, "Artist": artist, "Tonality": f"{key}A", "TotalTime": "24", "AverageBpm": "174"}
        items[f"rb:{i}"] = {"fields": dict(meta, BeatportID=str(n), Kind="Streaming"), "issue": "No local file"}
        if i == 11:
            # Different number and an unnumbered copy. Both need human review.
            for j, filename in enumerate(["880011_River - Kestrel.wav", "River - Kestrel.wav"]):
                path = imports / filename
                expected["hint" + str(j)] = render(path, 300000 + j)
                items["rb:" + str(501+j)] = {"fields": dict(meta, Location=str(path), Kind="WAV")}
        if i in (1, 4, 6, 8, 12, 15, 16):
            path = imports / f"{n}_{name}.wav"
            expected[str(n)] = render(path, n)
            items[f"rb:{100 + i}"] = {"fields": dict(meta, Location=str(path), Kind="WAV")}
            if i == 4:
                other = imports / f"{n}_{name} Alternative.wav"
                render(other, n + 18)
                items["rb:404"] = {"fields": dict(meta, Location=str(other), Kind="WAV")}
        if i in (2, 3, 5, 7, 9, 10, 18, 19, 20):
            media = {"stream_quality": "generated-wav", "location": "https://media.beatport.com/fixture?opaque=synthetic-private"}
            if i == 2:
                media.update(stream_quality=".flac", test_delay=True)
                expected[str(n)] = encoded(dest,n,"flac",artist=artist,title=name)
            elif i == 3:
                media["stream_quality"]=".256k.aac.mp4"
                expected[str(n)]=encoded(dest,n,"m4a")
            elif i == 5:
                media["test_status"] = 403
            elif i == 7:
                media["stream_only"] = True
            elif i == 9:
                write(dest, f"track-{n}", tracks[1])
            elif i == 10:
                media["size_bytes"] = 1
                render(dest / f"{n}.wav", n)
            elif i == 18:
                media["stream_quality"]=".flac"
                encoded(dest,n,"flac",tag=888999)
            elif i == 19:
                media["stream_quality"]=".flac"
                render(dest / f"{n}.flac",n)
            elif i == 20:
                media["track_id"]=100001
                render(dest / f"{n}.wav",n)
            write(dest, f"download-{n}", media)
    if profile.name == "fault":
        # Same catalog number, format, duration and track name. Only the
        # embedded credits or edit differ from the requested recording.
        for n, artist, title in [(100021, "River Island", "Dawn"), (100022, "River", "Dawn (Radio Edit)")]:
            write(dest, f"track-{n}", {"id": n, "name": "Dawn", "mix_name":"Original Mix", "artists":[{"name":"River"}], "length_ms":24000})
            write(dest, f"download-{n}", {"track_id":n, "stream_quality":".flac", "location":"https://media.beatport.com/check"})
            encoded(dest,n,"flac",artist=artist,title=title)
    ids = [1, 2, 3, 2, 4]
    lists = [{"key": "rk-list-1", "name": "After hours", "folder": [], "ids": ["rb:" + str(n) for n in ids]}]
    (imports / "master.db").write_text(json.dumps({"schema": 1, "folders": 0, "skipped_refs": 0, "items": items, "lists": lists}), encoding="utf-8")
    write(dest, "playlists", {"count": 1, "next": None, "results": [{"id": 92, "name": "Night drive", "track_count": len(ids)}]})
    write(dest, "playlist-92", {"count": len(ids), "next": None, "results": [{"position": p, "track": tracks[i]} for p, i in enumerate(ids, 1)]})
    write(dest, "search", {"tracks": [tracks[2]]})
    return expected


def account(profile, playlists, slots):
    """Account playlists for the background sync, every name generated.

    Cases by playlist index: 0 answers 429 with Retry-After once, 1 has two
    malformed entries, 2 has bare rows without optional fields, 3 uses
    `items` and cursors, 4 has no tracks page (one problem, the rest go on),
    5 has 5,100 rows in pages of 500, 6 has no update date, 7 neither an
    update date nor a count (read on every sync), 11 changes and 12 is
    deleted before the second sync. Rekordbox's cache: 8 has the same ID
    and name, 9 the same ID but another name and count (IDs do not
    correspond, so both stay), 10 another ID with the same name and count,
    and one playlist exists only in the cache."""
    assert playlists >= 14
    dest = profile / "Fixtures" / "Beatport"
    page = 50

    def tone(n):
        n %= 6000
        return {"id": 7100000 + n, "name": f"Tone {n}", "mix_name": "Original Mix", "artists": [{"name": "Lab"}],
                "length_ms": 200000 + n % 90 * 1000, "bpm": 124 + n % 30, "key": {"camelot_number": n % 12 + 1, "camelot_letter": "A"}}

    sizes = [slots // playlists + int(p < slots % playlists) for p in range(playlists)]
    sizes[5] = 5100
    meta = [{"id": 9300000 + p, "name": f"Generated set {p + 1:03d}", "track_count": sizes[p], "updated_date": "2026-12-01T10:00:00Z"}
            for p in range(playlists)]
    del meta[6]["updated_date"]
    del meta[7]["updated_date"], meta[7]["track_count"]
    requests = {}

    def tracks(p, size, extra=0):
        """Write one playlist's pages and return how many requests read it."""
        pid = meta[p]["id"]
        rows = [{"position": i + 1, "track": tone(p * 37 + i * 11 + extra)} for i in range(size)]
        if p == 1:
            rows[1]["track"] = {"id": 7199999, "name": ""}
            rows[3]["track"] = {"id": "0042", "name": "Bad number"}
        if p == 2:
            rows = [{"id": 7100000 + i, "name": f"Bare {i}"} for i in range(size)]
        per = 500 if p == 5 else page
        chunks = [rows[i:i + per] for i in range(0, len(rows), per)] or [[]]
        for n, chunk in enumerate(chunks, 1):
            last = n == len(chunks)
            if p == 3:
                body = {"items": chunk, "total": size, **({} if last else {"next_cursor": f"k{n + 1}"})}
                name = f"playlist-{pid}" + ("" if n == 1 else f"-ck{n}")
            else:
                body = {"count": size, "results": chunk,
                        "next": None if last else f"https://api.beatport.com/v4/my/playlists/{pid}/tracks/?page={n + 1}"}
                name = f"playlist-{pid}" + ("" if n == 1 else f"-p{n}")
            if p == 0 and n == 1:
                body["test_busy"] = 2
            write(dest, name, body)
        read = min(len(chunks), 5000 // per + 1)
        return read + (1 if p == 0 else 0)

    def listing(rows):
        pages = [rows[i:i + page] for i in range(0, len(rows), page)]
        for n, chunk in enumerate(pages, 1):
            write(dest, "playlists" + ("" if n == 1 else f"-p{n}"), {
                "count": len(rows), "results": chunk,
                "next": None if n == len(pages) else f"https://api.beatport.com/v4/my/playlists/?page={n + 1}"})
        return len(pages)

    first = listing(meta)
    for p in range(playlists):
        if p != 4:
            requests[p] = tracks(p, sizes[p])
    requests[4] = 1
    cache = profile / "Imports" / "rekordbox-beatport"
    cache.mkdir(parents=True)
    other = [(meta[8]["id"], meta[8]["name"], sizes[8], False),
             (meta[9]["id"], "Generated older name", sizes[9] + 3, True),
             (8800010, meta[10]["name"], sizes[10], False),
             (8800099, "Generated cache only", 3, True)]
    (cache / "upl").write_text("<rekordbox>" + "".join(
        f'<Playlist playlist_id="{i}" track_count="{n}" title="{t}"/>' for i, t, n, _ in other) + "</rekordbox>", encoding="utf-8")
    for i, _, n, rows in other:
        if rows:
            (cache / f"plt{i}").write_text("<rekordbox>" + "".join(
                f'<Tracks track_id="{7100000 + k}" title="Tone {k}" artist="Lab" duration="200000" key="F Minor" bpm="140"/>'
                for k in range(n)) + "</rekordbox>", encoding="utf-8")
    expected = {f"bp-playlist-{m['id']}": min(s, 5000) - (2 if p == 1 else 0)
                for p, (m, s) in enumerate(zip(meta, sizes)) if p != 4}
    expected[f"bp-rekordbox-{meta[9]['id']}"] = sizes[9] + 3
    expected["bp-rekordbox-8800099"] = 3

    def change():
        """Before the second sync: 11 gains a row, 12 is deleted."""
        sizes[11] += 1
        meta[11]["track_count"] = sizes[11]
        meta[11]["updated_date"] = "2026-12-02T10:00:00Z"
        rest = meta[:12] + meta[13:]
        pages = listing(rest)
        again = pages + tracks(11, sizes[11], extra=1) + 1 + tracks(7, sizes[7])
        after = dict(expected)
        after[f"bp-playlist-{meta[11]['id']}"] = sizes[11]
        del after[f"bp-playlist-{meta[12]['id']}"]
        return again, after

    problems = [meta[1]["name"], meta[4]["name"]]
    return dict(requests=first + sum(requests.values()), lists=expected, problems=problems, skipped=2,
                total=playlists, change=change, oversized=f"bp-playlist-{meta[5]['id']}", malformed=f"bp-playlist-{meta[1]['id']}")


def verify_sync(root, app, playlists=14, slots=700):
    """Sign in, let the account's playlists arrive, change the account, sync again."""
    profile = root / "sync"
    prepare(profile)
    plan = account(profile, playlists, slots)
    shots = {k: "sync" for k in ("bp-sync-progress", "bp-sync-lists", "bp-sync-sidebar")}
    first = run_desktops(root, app, ["sync"], "beatport", shots, timeout=400)["sync"]
    s = first["sync"]
    assert s["requests"] == plan["requests"], (s["requests"], plan["requests"])
    assert (s["done"], s["total"], s["skipped"]) == (plan["total"], plan["total"], plan["skipped"]), s
    assert s["problems"] == plan["problems"], s["problems"]
    assert s["lists"] == plan["lists"], (s["lists"], plan["lists"])
    assert s["notCached"] == 0
    assert plan["oversized"] in s["warnings"] and plan["malformed"] in s["warnings"]
    assert s["late"] == 0 and s["misses"] == 0 and s["duringPlay"] == 0, s
    assert [c["step"] for c in first["check"]] == ["sign-in", "playlists", "playlist tracks"]
    assert first["check"][1]["status"] == 200 and first["check"][2]["status"] == 200, first["check"]
    again_requests, after = plan["change"]()
    (profile / "beatport-sync.json").unlink()
    again = run_desktops(root, app, ["sync"], "beatport", {}, timeout=400)["sync"]["again"]
    assert again["requests"] == again_requests, (again["requests"], again_requests)
    assert again["lists"] == after, again["lists"]
    assert again["skipped"] == 0 and again["problems"] == [plan["problems"][1]], again
    for f in profile.glob("*.json"):
        text = f.read_text(encoding="utf-8")
        assert "generated-test-only" not in text, f
    assert not (profile / "Beatport.signin").exists()
    return {"playlists": playlists, "slots": slots, "first": s, "again": again, "check": first["check"]}


def verify(root, app):
    expected = prepare(root / "one")
    prepare(root / "fault")
    original = {f: digest(f.read_bytes()) for kind in ("Imports","Downloads","Purchases") for f in root.glob(f"*/{kind}/*") if f.is_file()}
    photos = {k: "one" for k in ("bp-library", "bp-review", "bp-small", "bp-options", "bp-different", "bp-listen", "bp-search", "bp-list", "bp-queue", "bp-settings", "bp-purchases", "bp-saved", "bp-local-link")}
    first = run_desktops(root, app, ["one"], "beatport", photos)["one"]
    again = run_desktops(root, app, ["review"], "beatport", {"bp-restart": "review","bp-direct":"review"})["review"]
    fault = run_desktops(root, app, ["fault"], "beatport", {"bp-fault": "fault", "bp-paused": "fault", "bp-fixed": "fault"})["fault"]
    assert first["manual"] == expected["manual"]
    assert first["suggested"] == expected["hint1"]
    assert first["audition"]["start"] == 8 * 48000 and first["audition"]["at"] >= 9 * 48000
    assert first["folder"] == again["folder"] == expected["100013"]
    assert first["tagged"] == again["tagged"] == expected["100014"]
    assert first["purchase"] == again["purchase"] == expected["100009"] and again["stoppedWatching"]
    assert again["direct"] == {"native":expected["100001"],"purchase":expected["100009"],"fullIgnored":True,"starts":[1,1,1,0]}
    assert first["playlist"] == again["playlist"]
    ids = again["playlist"]
    assert ids[1:4] == [expected["100002"], expected["100003"], expected["100002"]]
    assert again["played"] == [expected["100002"], expected["100001"], expected["100003"]]
    assert len(fault["errors"]) == 9 and fault["cancelled"]
    errors = {e["id"]: e["message"] for e in fault["errors"]}
    assert "different artist" in errors["100021"] and "title or mix" in errors["100022"]
    assert fault["recovered"] == expected["manual"] and fault["retried"] == 8
    assert fault["paused"] and fault["continued"] == expected["100003"]
    assert [digest(f.read_bytes()) for f in (root / "fault" / "Music" / "Beatport").iterdir()] == [expected["100003"]]
    assert sorted(digest(f.read_bytes()) for f in (root / "one" / "Music" / "Beatport").iterdir()) == sorted(ids[1:3])
    for role in ("one", "fault"):
        p = root / role
        assert not (p / "Beatport.signin").exists()
        for f in p.glob("*.json"):
            text = f.read_text(encoding="utf-8")
            assert not any(fragment in text for fragment in ("synthetic-private", "generated-test-only", "media.beatport.com")), f
    assert all(digest(f.read_bytes()) == sha for f, sha in original.items())
    sync = verify_sync(root, app)
    result = {"desktop": digest((app / "Selecta.exe").read_bytes()), "offline_fixture": True,
              "source_files_unchanged": len(original), "audio_verified": again["played"], "audition": first["audition"],
              "saved_occurrences": len(ids), "downloads": 2, "errors": fault["errors"], "cancelled": True,
              "direct_load": again["direct"], "offline_lists": first["offlineLists"], "offline_links": first["links"], "browser_purchase": first["purchase"], "watch_stopped": again["stoppedWatching"],
              "manual_recovery": fault["recovered"], "retried": fault["retried"],
              "paused": fault["paused"], "resumed_only": fault["continued"], "suggested": first["suggested"], "account_sync": sync,
              "reproduce": f"python -B Tests/beatport.py work/fresh-beatport {app_argument(app)}"}
    write(root, "beatport-results", result)
    print(json.dumps(result))


if __name__ == "__main__":
    root = Path(sys.argv[1]).resolve()
    root.mkdir(parents=True)
    app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(strict=True)
    verify(root, app)
