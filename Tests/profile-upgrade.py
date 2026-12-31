"""Create synthetic profiles in an older package and reopen them in a newer one."""

import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import sys

from release_path import APP_PATH
from room_lab import run_desktops
from xml_fixture import fixture


def digest(path):
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def run(app, profile, action):
    if action in ("importxml", "relink"):
        fixture(profile, action == "relink")
    with (profile / (action + ".log")).open("x", encoding="utf-8") as log:
        subprocess.run(
            [sys.executable, "-X", "utf8", "-B", "Tests/ui.py", profile, action, app],
            check=True,
            stdout=log,
            stderr=subprocess.STDOUT,
            timeout=145,
        )
    result = json.loads((profile / (action + ".json")).read_bytes())
    assert result["ok"]
    return result


def check(profile, before, after):
    if profile == "collection":
        assert before["link"]["items"] and after["link"]["items"]
        assert before["metadata"] != after["metadata"]
        assert after["cues"] and after["overlay"]
        return ["playlist", "changed XML", "local cues"]
    assert after["original"] == before["take"]
    if profile == "flx10":
        keys = ["reviewLocked", "restored", "nativeRestored"]
    else:
        keys = [
            "reviewLocked",
            "audioDisarmed",
            "outputsRemembered",
            "faderRemembered",
            "portRemembered",
            "marksRemembered",
            "partHistory",
        ]
    assert all(after[key] for key in keys)
    return keys


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("previous", type=Path)
    parser.add_argument("current", type=Path, nargs="?", default=Path(APP_PATH))
    parser.add_argument(
        "--skip",
        nargs="*",
        default=[],
        help="cases whose first half the older app can't finish. 0.7.12 can't do collection, where Tests/libraries.py takes an older app instead, or flx10-plus",
    )
    args = parser.parse_args()
    root = args.root.resolve()
    prior = args.previous / "Selecta.exe"
    if not prior.is_file():
        prior = args.previous / "SecondRise.exe"
    prior = prior.resolve(strict=True)
    current = (args.current / "Selecta.exe").resolve(strict=True)
    report = {"previous": digest(prior), "current": digest(current), "cases": {}}
    assert report["previous"] != report["current"]
    root.mkdir(parents=True, exist_ok=False)
    for name, first, second in [
        ("collection", "importxml", "relink"),
        ("flx10", "flx10", "flx10-resume"),
        ("flx10-plus", "flx10-plus", "flx10-restart"),
    ]:
        if name in args.skip:
            print("SKIP", name, flush=True)
            continue
        profile = root / name
        profile.mkdir()
        before = run(prior, profile, first)
        original = {
            file: digest(file)
            for file in (profile / "Takes").glob("*/*")
            if file.name
            in (
                "take.json",
                "levels.jsonl",
                "moves.jsonl",
                "display.jsonl",
                "levels.jsonl.gz",
                "moves.jsonl.gz",
                "display.jsonl.gz",
                "master.wav",
            )
        }
        if name != "collection":
            assert len(original) >= 4
        after = run(current, profile, second)
        assert all(digest(file) == sha for file, sha in original.items())
        verified = check(name, before, after)
        if name == "flx10-plus":
            output = json.loads((profile / "decks.json").read_bytes())["output"]
            assert output["compressor"] is False and output["makeup"] == 0
            verified.append("compressor opt-out")
        report["cases"][name] = {
            "originalFilesUnchanged": len(original),
            "verified": verified,
        }
        print("PASS", name, report["cases"][name], flush=True)

    # The older four-deck scenario needs foreground focus. Exercise its real
    # layout settings through the divider scenario without stealing focus.
    layout = root / "layout"
    layout.mkdir()
    shots = dict.fromkeys(
        (
            "desktop",
            "more-tracks",
            "more-waves",
            "rows",
            "quad",
            "small",
            "full-hd",
            "large",
            "locked",
        ),
        "one",
    )
    first = run_desktops(layout, prior.parent, ["one"], "resize", shots, timeout=155, executable=prior.name)
    second = run_desktops(layout, current.parent, ["review"], "resize", {}, timeout=60)
    locked = first["one"]["sections"]["locked"]
    restored = second["review"]["sections"]["persisted"]
    assert len(locked["panes"]) == len(restored["panes"]) == 2
    assert [p["selected"] for p in locked["panes"]] == [
        p["selected"] for p in restored["panes"]
    ]
    # Older versions at the default text size drew the exact slider value.
    # The new layout aligns both rows to whole pixels, rounding a tie up.
    saved = first["one"].get("savedWaveHeight", locked["waves"])
    assert second["review"]["savedWaveHeight"] == saved
    aligned = 2 * ((saved + 1) // 2)
    assert restored["waves"] == aligned, (saved, aligned, restored["waves"])
    report["cases"]["layout"] = {
        "lockedAfterRestart": True,
        "savedWaveHeight": saved,
        "waves": restored["waves"],
    }
    print("PASS layout", report["cases"]["layout"], flush=True)
    (root / "results.json").write_text(
        json.dumps(report, indent=2) + "\n", encoding="utf-8"
    )


if __name__ == "__main__":
    main()
