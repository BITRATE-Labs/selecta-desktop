"""Measure the full center-to-center fader travel in a real, isolated window."""

from pathlib import Path
import json
import sys
from room_lab import read, run_desktops, digest


def run(root, app):
    ids = [
        "1700-1125-125",
        "1280-720-100",
        "1920-1080-100",
        "1920-1080-125",
        "1920-1080-150",
        "2560-1440-125",
        "3840-2160-150",
        "3840-2160-200",
    ]
    root.mkdir(parents=True, exist_ok=False)
    run_desktops(root, app, ["one"], "faders", {k: "one" for k in ids}, timeout=150)
    r = read(root / "one/faders-one.json")
    assert r["ok"] and len(r["moves"]) == 47 and len(set(r["synced"])) == 1
    out = {}
    for key in ids:
        case = r["results"][key]
        row = {"tracks": case["visible"]}
        for name in ("tempo", "channel"):
            rails = case[name]
            assert len(rails) == 4
            lengths = [b["travel"] for b in rails]
            row[name] = lengths
            row[name + "Misses"] = [
                (r["signal"], r["misses"]) for r in rails if r["misses"]
            ]
            row[name + "Offset"] = max(r["offset"] for r in rails)
        out[key] = row
        print(key, row["tempo"], row["channel"], row["tracks"], flush=True)
    (root / "travel.json").write_text(
        json.dumps(
            {
                "exe": digest((app / "Selecta.exe").read_bytes()),
                "layout": out,
                "moves": r["moves"],
                "synced": r["synced"],
            },
            indent=2,
        )
    )
    for k, row in out.items():
        for name in ("channel", "tempo"):
            heights = row[name]
            assert min(heights) >= (68 if name == "channel" else 90), (k, name, heights)
            assert max(heights) - min(heights) < 1, (k, name, heights)
            assert not row[name + "Misses"] and row[name + "Offset"] < 1, (k, row)
    return out


if __name__ == "__main__":
    run(Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve(strict=True))
