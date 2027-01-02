"""Check the actual reader with synthetic rows. No database or accounts."""
from pathlib import Path
import json
import runpy
from types import SimpleNamespace

reader = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                            "Scripts/Rekordbox/read_library.py"))
rows = {
    "artist": [{"ID": 2, "Name": "Selecta Lab"}],
    "content": [
        {"ID": 1, "FileType": 20, "FolderPath": "/v4/catalog/tracks/100012/",
         "Title": "Night Drive", "ArtistID": 2, "ColorID": "0", "AnalysisDataPath": "/grid/one.DAT"},
        {"ID": 2, "FileType": 1, "FolderPath": r"C:\Generated\100012_Night Drive.wav",
         "BitDepth": 24, "ColorID": "6"},
        {"ID": 3, "FileType": 21, "FolderPath": "/v4/catalog/tracks/100012/"},
        {"ID": 4, "FileType": 20, "FolderPath": "/v4/catalog/tracks/100012/?ticket=sample"},
        {"ID": 5, "FileType": 20, "FolderPath": "/v4/catalog/tracks/00/"},
        {"ID": 6, "FileType": "20", "FolderPath": "/v4/catalog/tracks/100013",
         "AnalysisDataPath": "../other.DAT"},
        {"ID": 7, "FileType": 1, "FolderPath": r"\\Server\Music\Away.wav"},
    ],
    "cue": [{"ID": 3, "ContentID": 1, "InMsec": 1234, "Kind": 1}],
    "playlist": [{"ID": 42, "Name": "Repeat", "Attribute": 0}],
    "playlist_songs": [
        {"PlaylistID": 42, "TrackNo": pos, "ID": pos, "ContentID": song}
        for pos, song in [(3, 1), (1, 1), (2, 3)]
    ],
}


def fetch(table, columns):
    for row in rows.get(table, []):
        yield SimpleNamespace(**{key: row.get(key) for key in columns.split()})


jacket = "/PIONEER/Artwork/012/34567-89ab-cdef-0123-456789abcdef/artwork.jpg"
rows["content"][0]["ImagePath"] = jacket
rows["content"][1]["ImagePath"] = jacket
snapshot = reader["build_index"](fetch)
assert snapshot["artwork"] == {"rb:2": "01234567-89ab-cdef-0123-456789abcdef"}
for invalid in ["https://example.invalid/cover.jpg", "../" + jacket, jacket + "/..", jacket.replace("34567", "..")]:
    rows["content"][1]["ImagePath"] = invalid
    assert not reader["build_index"](fetch)["artwork"]
items = snapshot["items"]
assert snapshot["lists"][0]["ids"] == ["rb:1", "rb:3", "rb:1"]
assert items["rb:1"]["fields"]["Artist"] == "Selecta Lab"
assert items["rb:1"]["cues"][0]["at"] == 1234 * 48
assert items["rb:1"]["fields"]["BeatportID"] == "100012"
assert items["rb:2"]["fields"]["Colour"] == "Aqua"
assert items["rb:2"]["fields"]["BitsPerSample"] == "24"
assert "Colour" not in items["rb:1"]["fields"]
assert items["rb:6"]["fields"]["BeatportID"] == "100013"
assert [items[f"rb:{n}"]["fields"]["Kind"] for n in (1, 2, 7)] == ["Streaming", "WAV", "WAV"]
assert snapshot["analysis"] == {"rb:1": "grid/one.DAT"}
for number in (2, 3, 4, 5):
    assert "BeatportID" not in items[f"rb:{number}"]["fields"]
for key, row in items.items():
    assert ("Location" in row["fields"]) == (key == "rb:2")
    assert ("issue" in row) == (key != "rb:2")
stored = json.dumps(snapshot)
assert "/v4/" not in stored and "ticket" not in stored

# A hot cue's colour is its ColorTableIndex and a memory cue's is its Color.
# Without one, or with an unknown number, Selecta's own look stays.
looks = [
    (1, -1, -1, 42, ("#e62828", "mark")), (9, -1, 255, 1, ("#305aff", "mark")),
    (5, 90, 255, 62, ("#6473ff", "loop")), (0, -1, 0, None, ("#ff3d9a", "mark")),
    (0, 90, 7, 0, ("#a24dff", "loop")), (1, -1, -1, None, None), (2, -1, 255, 0, None),
    (3, -1, 255, 21, None), (5, 90, 255, 36, None), (6, -1, 3, 63, None),
    (0, -1, -1, 42, None), (0, 90, 255, 0, None), (0, -1, 8, None, None),
]
rows["cue"] = [
    {"ID": n, "ContentID": 1, "InMsec": n, "OutMsec": end, "Kind": kind, "Color": color, "ColorTableIndex": index}
    for n, (kind, end, color, index, _) in enumerate(looks)
]
cues = reader["build_index"](fetch)["items"]["rb:1"]["cues"]
assert [(c["art"]["ink"], c["art"]["icon"]) if "art" in c else None for c in cues] == [look[-1] for look in looks]
rows["cue"] = rows["cue"][:1]
print("Beatport reader kept cues and order, distinguished other providers and dropped raw references.")

# Sequence numbers restart within each folder. Top-level playlists and
# same-name folders may interleave. Empty entries retain an independent key.
rows["playlist"] = [
    {"ID": ident, "Name": name, "ParentID": parent, "Seq": pos, "Attribute": kind}
    for ident,name,parent,pos,kind in [
        (10,"Before",0,1,0),(14,"Finish",0,5,0),(11,"Heavy",0,2,1),
        (12,"Middle",0,3,0),(13,"Heavy",0,4,1),(15,"Empty",0,6,1),
        (23,"Second",11,3,0),(21,"First",11,1,0),(22,"Liquid",11,2,1),
        (42,"Repeat",22,1,0),(60,"After",13,1,0)
    ]
]
ordered=reader["build_index"](fetch)
assert [v["name"] for v in ordered["lists"]] == ["Before","First","Repeat","Second","Middle","After","Finish"]
assert [(v["key"],v["depth"],v["at"]) for v in ordered["outline"]] == [
    ("rk-folder-11",0,1),("rk-folder-22",1,2),("rk-folder-13",0,5),("rk-folder-15",0,7)
]
assert ordered["lists"][2]["folder"] == ["Heavy","Liquid"]
assert ordered["lists"][2]["ids"] == ["rb:1","rb:3","rb:1"]
print("Native playlist sequence, repeated edits and empty folders passed")

rows["artist"].append({"ID": 8, "Name": "$A7:v1:abcdef123456"})
rows["content"].extend([
    {"ID": 7, "Title": "$A7:v1:abcdef123456", "ArtistID": 8,
     "FolderPath": r"C:\Music\Clear name.wav"},
    {"ID": 8, "Title": "$A7:v1:abcdef123456", "ArtistID": 8,
     "FolderPath": "$A7:v1:opaque123456", "BPM": 17500},
])
masked = reader["build_index"](fetch)["items"]
assert masked["rb:7"]["fields"]["Name"] == "Clear name"
assert masked["rb:8"]["fields"]["Name"] == "Rekordbox track 8"
assert masked["rb:8"]["fields"]["AverageBpm"] == "175.0"
assert "$A7:" not in json.dumps(masked)
assert "XML" in masked["rb:8"]["issue"]

# Rekordbox hides a Spotify title and artist but keeps the track ID.
code = "AbCdEfGhIjKlMnOpQrStUv"
for number, address in [(9, "spotify:track:" + code), (10, "spotify:track:" + code + "?si=ticket"),
                        (11, "spotify:episode:" + code), (12, "spotify:track:short")]:
    rows["content"].append({"ID": number, "FileType": 25, "Title": "$A7:v1:abcdef123456",
                            "ArtistID": 8, "FolderPath": address, "Length": 211})
streamed = reader["build_index"](fetch)["items"]
assert streamed["rb:9"]["fields"]["SpotifyID"] == code
assert "Artist" not in streamed["rb:9"]["fields"]
assert "XML" not in streamed["rb:9"]["issue"]
for number in (1, 2, 8, 10, 11, 12):
    assert "SpotifyID" not in streamed[f"rb:{number}"]["fields"]
rows["content"].extend([
    {"ID": 13, "FileType": 22, "Title": "Tide", "ArtistID": 2, "FolderPath": "tidal:tracks:123456", "Length": 211},
    {"ID": 14, "FileType": 22, "Title": "Tide", "ArtistID": 2, "FolderPath": "tidal:tracks:123456?token=ticket"},
    {"ID": 15, "FileType": 22, "Title": "Tide", "ArtistID": 2, "FolderPath": "tidal:tracks:0123"},
])
streamed = reader["build_index"](fetch)["items"]
assert streamed["rb:13"]["fields"]["TIDALID"] == "123456"
assert streamed["rb:13"]["fields"]["Artist"] == "Selecta Lab"
for number in (1, 2, 9, 14, 15):
    assert "TIDALID" not in streamed[f"rb:{number}"]["fields"]
assert "tidal:" not in json.dumps(streamed)
assert "spotify:" not in json.dumps(streamed) and "ticket" not in json.dumps(streamed)

rows["history"] = [
    {"ID": 1, "DateCreated": "2025-06-01", "Attribute": 0},
    {"ID": 2, "DateCreated": "2025-05-19", "Attribute": 1},
    {"ID": 3, "DateCreated": "Unknown", "Attribute": 0},
]
rows["history_songs"] = [
    {"ID": n, "HistoryID": 1, "TrackNo": n, "ContentID": value}
    for n, value in [(4, 8), (1, 8), (3, "missing"), (2, 5)]
]
def fetch_history(table, columns, histories=None):
    if table == "history_songs":
        assert histories == ["1"]
    return fetch(table, columns)

assert reader["recent_sessions"](fetch_history) == [
    {"started": 1748736000000, "ids": ["rb:8", "rb:5", None, "rb:8"]}
]
assert "sessions" not in snapshot
