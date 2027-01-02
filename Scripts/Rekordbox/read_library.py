"""Translate a temporary query-only library snapshot into a local browsing index.

A copied database and optional sidecars are supplied by the desktop. No network,
music decoding, writes to the source library or back-sync operations.
"""
from __future__ import annotations

import contextlib
import io
import json
import logging
import os
import re
from pathlib import Path, PureWindowsPath
import sys
import warnings
from collections import defaultdict

# By their number in djmdColor. A DJ may have renamed them there.
COLORS = dict(zip("12345678", "Pink Red Orange Yellow Green Aqua Blue Purple".split()))
# A memory cue has one of the same eight, counted from 0. The shades are
# those of the track colours in src/track-columns.ts.
MEMORY_COLORS = dict(zip("01234567", """
    #ff3d9a #ff3b3b #ff9f2e #ffe23d #3ddc5a #25fde9 #3d7dff #a24dff""".split()))
# A hot cue or hot loop, by its ColorTableIndex from 1. The picker offers 16 of
# these: 1 5 9 14 18 22 26 30 32 38 42 45 49 56 60 62. A player can set the rest.
HOT_COLORS = dict(zip(map(str, range(1, 63)), """
    #305aff #5073ff #508cff #50a0ff #50b4ff #50b0f2 #50aee8 #45acdb
    #00e0ff #19daf0 #32d2e6 #21b4b9 #20aaa0 #1fa392 #19a08c #14a584
    #14aa7d #10b176 #30d26e #37de5a #3ceb50 #28e214 #7dc13d #8cc832
    #9bd723 #a5e116 #a5dc0a #aad208 #b4c805 #b4be04 #bab404 #c3af04
    #e1aa00 #ffa000 #ff9600 #ff8c00 #ff7500 #e0641b #e0461e #e0301e
    #e02823 #e62828 #ff376f #ff2d6f #ff127b #f51e8c #eb2da0 #e637b4
    #de44cf #de448d #e630b4 #e619dc #e600ff #dc00ff #cc00ff #b432ff
    #b93cff #c542ff #aa5aff #aa72ff #8272ff #6473ff""".split()))
# What a player saves for a cue and a loop that nobody gave a colour.
del HOT_COLORS["21"], HOT_COLORS["36"]


def _number(value):
    try:
        return max(0, int(value))
    except (ValueError, TypeError):
        return 0


def _text(value):
    text = "" if value is None else str(value).strip()
    # Some Rekordbox fields contain opaque placeholders instead of display text.
    return "" if text.startswith("$A7:v1:") else text


def cue(row):
    start = int(row.InMsec if row.InMsec is not None else -1)
    if start < 0 or start >= 86400000:
        return None
    end = _number(row.OutMsec)
    loop = start < end < 86400000
    kind = _number(row.Kind)
    # Library numbering reserves 4 between the original three hot cues
    # and the extended bank. Keep the remaining points in the cue list.
    slot = kind - 1 if 1 <= kind <= 3 else kind - 2 if 5 <= kind <= 9 else None
    ink = (MEMORY_COLORS.get(str(row.Color)) if slot is None
           else HOT_COLORS.get(str(row.ColorTableIndex)))
    point = {"key": "rb-cue-" + str(row.ID), "name": _text(row.Comment),
             "at": start * 48, "end": end * 48 if loop else None,
             "kind": "loop" if loop else "cue", "slot": slot}
    if ink:
        point["art"] = {"ink": ink, "icon": "loop" if loop else "mark"}
    return point


def beatport_track(raw, kind):
    # Only a Beatport library row may claim a bare catalogue path. Do not
    # keep signed URLs, queries, other providers or account information.
    if _number(kind) != 20:
        return None
    match = re.fullmatch(r"/v4/catalog/tracks/([1-9][0-9]{0,9})/?", _text(raw))
    return match[1] if match else None


def spotify_track(raw):
    match = re.fullmatch(r"spotify:track:([A-Za-z0-9]{22})", _text(raw))
    return match[1] if match else None


def tidal_track(raw):
    match = re.fullmatch(r"tidal:tracks?:([1-9][0-9]{0,18})", _text(raw))
    return match[1] if match else None


def local_path(raw):
    # Provider locators stay unavailable. They must never be opened as
    # Windows paths, sent to a room or copied into the native cache.
    if not raw:
        return ""
    path = PureWindowsPath(raw)
    if len(path.drive) != 2 or not path.drive[0].isalpha() or not path.is_absolute():
        return ""
    if ".." in path.parts or ":" in str(path)[2:]:
        return ""
    return str(path)


def build_index(fetch):
    def names(table, field="Name"):
        return {str(row.ID): _text(getattr(row,field)) for row in fetch(table, "ID "+field)}

    artists = names("artist")
    albums = names("album")
    labels = names("label")
    genres = names("genre")
    keys = names("key","ScaleName")
    points = defaultdict(list)
    for row in fetch("cue", "ID ContentID InMsec OutMsec Comment Kind Color ColorTableIndex"):
        converted = cue(row)
        if converted is not None:
            points[str(row.ContentID)].append(converted)

    items = {}
    analysis = {}
    artwork = {}
    for row in fetch("content",
            "ID Title FolderPath FileType ArtistID GenreID AlbumID LabelID KeyID ComposerID RemixerID "
            "Length Rating BPM TrackNo DiscNo StockDate ReleaseYear DJPlayCount BitRate "
            "FileSize SampleRate BitDepth ColorID Commnt Subtitle ISRC AnalysisDataPath ImagePath"):
        code = str(row.ID)
        provider = beatport_track(row.FolderPath, getattr(row, "FileType", None))
        spotify = spotify_track(row.FolderPath)
        path = local_path(row.FolderPath)
        hidden = str(row.Title).strip().startswith("$A7:v1:")
        name = _text(PureWindowsPath(path).stem) if path else ""
        name = name or (f"Rekordbox track {code}" if hidden else "Streaming track")
        tags = {
            "TrackID":code, "Name":_text(row.Title) or name,
            "Artist":artists.get(str(row.ArtistID)), "Album":albums.get(str(row.AlbumID)),
            "Genre":genres.get(str(row.GenreID)), "Label":labels.get(str(row.LabelID)),
            "Tonality":keys.get(str(row.KeyID)), "Composer":artists.get(str(row.ComposerID)),
            "Remixer":artists.get(str(row.RemixerID)), "TotalTime":row.Length,
            "Rating":row.Rating, "AverageBpm":_number(row.BPM)/100 if row.BPM else None,
            "TrackNumber":row.TrackNo,"DiscNumber":row.DiscNo,"DateAdded":row.StockDate,
            "Year":row.ReleaseYear,"PlayCount":row.DJPlayCount,"BitRate":row.BitRate,
            "Size":row.FileSize, "SampleRate":row.SampleRate, "Comments":row.Commnt,
            "BitsPerSample":row.BitDepth, "Colour":COLORS.get(str(row.ColorID)),
            "Mix":row.Subtitle, "ISRC":row.ISRC,
            "Kind":PureWindowsPath(_text(row.FolderPath)).suffix[1:].upper() or ("" if path else "Streaming"),
            "Location":path, "BeatportID":provider, "SpotifyID":spotify,
            "TIDALID":tidal_track(row.FolderPath),
        }
        item = {"fields":{k:_text(v) for k,v in tags.items() if v is not None and _text(v)}}
        if code in points:
            item["cues"] = sorted(points[code],key=lambda c:(c["at"],c["key"]))
        if not path:
            item["issue"] = "Find a local copy on Beatport" if provider else "No local audio file in Rekordbox"
            if hidden and not provider and not spotify:
                item["issue"] = "Metadata unavailable. Import a Rekordbox XML export or add the music folder."
        items["rb:"+code] = item
        # Keep only the artwork ID for a local track, never an arbitrary path.
        image = _text(getattr(row, "ImagePath", "")).replace("\\", "/")
        match = re.fullmatch(
            r"/?PIONEER/Artwork/([a-f0-9]{3})/([a-f0-9]{5}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})/artwork\.jpg",
            image, re.I | re.ASCII)
        if path and not provider and match:
            artwork["rb:"+code] = (match[1] + match[2]).lower()
        # The application looks up the first beat when an edit is selected.
        # Keep streaming URLs and arbitrary external paths out of the index.
        relative = _text(row.AnalysisDataPath).replace("\\", "/").lstrip("/")
        if ((path or provider) and relative.lower().endswith(".dat") and ":" not in relative
                and all(p not in ("", ".", "..") for p in relative.split("/"))):
            analysis["rb:"+code] = relative

    entries = defaultdict(list)
    for row in fetch("playlist_songs", "PlaylistID TrackNo ContentID ID"):
        entries[str(row.PlaylistID)].append((_number(row.TrackNo),str(row.ID),"rb:"+str(row.ContentID)))
    lists = []
    skipped = 0
    smart = 0
    # Seq is relative to siblings. Walk each parent independently so
    # playlists and folders can alternate and empty folders survive.
    nodes = list(fetch("playlist","ID Name Seq ParentID Attribute"))
    folders = {str(r.ID): r for r in nodes if r.Attribute==1}
    children = defaultdict(list)
    for row in nodes:
        parent = str(row.ParentID)
        children[parent if parent in folders else None].append(row)
    for siblings in children.values():
        siblings.sort(key=lambda r: (_number(r.Seq), _number(r.ID), str(r.ID)))
    seen = set()
    outline = []

    def visit(row, parents):
        nonlocal smart, skipped
        ref = str(row.ID)
        if ref in seen or len(parents) > 64:
            return
        seen.add(ref)
        if row.Attribute == 1:
            name = _text(row.Name) or "Untitled folder"
            outline.append({"key": "rk-folder-"+ref, "name": name,
                            "depth": len(parents), "at": len(lists)})
            for child in children[ref]:
                visit(child, parents + [name])
            return
        if row.Attribute != 0:
            smart += 1
        ids=[]
        for _,_,ident in sorted(entries[ref]):
            if ident in items:
                ids.append(ident)
            else:
                skipped+=1
        lists.append({"key":"rk-list-"+ref,"name":_text(row.Name) or "Untitled playlist",
                      "folder":parents,"ids":ids})
    for node in children[None]:
        visit(node, [])
    # Keep malformed cycles reachable, once each, without recursion loops.
    for node in nodes:
        if str(node.ID) not in seen:
            visit(node, [])
    return {"schema":1, "outline":outline, "items":items, "analysis":analysis, "artwork":artwork, "lists":lists, "folders":len(folders),
            "smart":smart, "skipped_refs":skipped}


def recent_sessions(fetch):
    from datetime import date
    # A load list is ordered evidence, not a public set. Keep missing rows
    # in place, and return no names, paths or external addresses.
    histories = []
    for row in fetch("history", "ID Attribute DateCreated"):
        if row.Attribute or not row.DateCreated:
            continue
        try:
            day = date.fromisoformat(str(row.DateCreated)[:10])
        except ValueError:
            continue
        histories.append(((day - date(1970, 1, 1)).days * 86400000, str(row.ID)))
    latest = sorted(histories, reverse=True)[:200]
    if not latest:
        return []
    ordered = defaultdict(list)
    for row in fetch("history_songs", "HistoryID ContentID TrackNo ID", [k for _, k in latest]):
        code = str(row.ContentID)
        ident = "rb:" + code if re.fullmatch(r"[0-9]{1,20}", code) else None
        ordered[str(row.HistoryID)].append((_number(row.TrackNo), str(row.ID), ident))
    return [
        {"started": started, "ids": [item[2] for item in sorted(ordered[key])[-500:]]}
        for started, key in latest if len(ordered[key]) >= 2
    ]


def read_copy(file, sessions=False):
    from pyrekordbox import Rekordbox6Database
    from sqlalchemy import text
    db = Rekordbox6Database(path=file, db_dir=file.parent)
    engine = db.session.get_bind()
    try:
        db.session.execute(text("PRAGMA query_only = ON"))
        if db.session.execute(text("PRAGMA query_only")).scalar() != 1:
            raise RuntimeError("Query-only mode unavailable")

        def fetch(table, columns, histories=None):
            query = getattr(db,"get_"+table)()
            entity = query.column_descriptions[0]["entity"]
            if histories is not None:
                query = query.filter(entity.HistoryID.in_(histories))
            selected = [getattr(entity, name) for name in columns.split()]
            return query.filter(entity.rb_local_deleted == 0).with_entities(*selected).yield_per(1000)
        return recent_sessions(fetch) if sessions else build_index(fetch)
    finally:
        db.close()
        engine.dispose()


def main():
    sessions = sys.argv[2:] == ["--sessions"]
    if len(sys.argv) != 2 and not sessions:
        return 2
    scratch=Path(sys.argv[1]).resolve()
    file=scratch/"master.db"
    # Require the private staging folder produced by the desktop.
    if not scratch.name.startswith("selecta-library-") or not file.is_file() or file.is_symlink():
        return 2
    warnings.simplefilter("ignore")
    logging.disable(logging.CRITICAL)
    os.environ["OPENBLAS_NUM_THREADS"]="1"
    try:
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            result=read_copy(file, sessions)
            with (scratch/"library.json").open("x",encoding="utf8") as out:
                json.dump(result,out,separators=(",",":"),ensure_ascii=False)
        return 0
    except Exception:
        # No unfiltered library diagnostics leave the process.
        return 3

if __name__ == "__main__":
    raise SystemExit(main())
