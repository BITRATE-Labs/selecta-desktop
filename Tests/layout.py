"""Exercise the portable desktop and select named frames from its own window."""

from release_path import APP_PATH
import json
import pathlib
import shutil
import subprocess
import sys

from xml_fixture import fixture

sys.stdout.reconfigure(encoding="utf-8")
Path = pathlib.Path
root = Path(sys.argv[1]).resolve()
app = Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
    strict=True
)
exe = app / "Selecta.exe"
images = root / "Pictures"
images.mkdir(exist_ok=True, parents=True)


def read(profile, name):
    return json.loads((profile / (name + ".json")).read_text(encoding="utf8"))


def pictures(profile, name, stages):
    samples = read(profile, name + "-frames")
    offset = read(profile, name + "-wall")["offset"]
    labels = []
    for title, stage in stages.items():
        t = stage["at"] - offset
        nearest = min(samples, key=lambda frame: abs((frame[1] + frame[2]) / 2 - t))
        labels.append((nearest[0], title, round((nearest[1] + nearest[2]) / 2 - t, 1)))
    labels.sort()
    assert len(set(n for n, _, ms in labels)) == len(labels)
    selection = "select=" + "+".join("eq(n\\," + str(n) + ")" for n, _, _ in labels)
    subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-y",
            "-i",
            str(profile / (name + ".mp4")),
            "-vf",
            selection,
            "-fps_mode",
            "vfr",
            "-threads",
            "2",
            str(profile / (name + "-%02d.png")),
        ],
        check=True,
    )
    for i, (_, title, delay) in enumerate(labels, 1):
        f = profile / (name + "-%02d.png" % i)
        shutil.copyfile(
            f, images / ((name + "-" if title == "Empty" else "") + title + ".png")
        )
        print(name, title, delay, "ms", flush=True)
    (profile / (name + "-pictures.json")).write_text(json.dumps(labels, indent=2))


def run(name):
    profile = root / {
        "restore": "four",
        "flx10-resume": "flx10",
        "flx-models-resume": "flx-models",
        "flx10-restart": "flx10-plus",
        "importxml": "collection",
        "relink": "collection",
    }.get(name, name)
    if not (profile / (name + ".json")).is_file():
        if name in ("importxml", "relink"):
            fixture(profile, name == "relink")
        with open(root / (name + ".log"), "w", encoding="utf8") as log:
            subprocess.run(
                [
                    sys.executable,
                    "-X",
                    "utf8",
                    "Tests/ui.py",
                    str(profile),
                    name,
                    str(exe),
                ],
                stdout=log,
                stderr=subprocess.STDOUT,
                timeout=145,
            )
    report = read(profile, name)
    if report.get("charts"):
        pictures(profile, name, report["charts"])
    regions = ("opening", "loaded", "reset", "compact") if name != "preview" else ()
    for field in regions:
        if field in report:
            print(field, report[field], flush=True)
    if not report.get("ok"):
        print(str(report.get("text", ""))[:525])
        raise AssertionError(name + " " + report.get("error", "missing status"))
    if name in ("four", "fx", "flx10", "flx10-plus"):
        take = profile / "Takes" / report["take"]
    if name == "four":
        subprocess.run(
            ["node", "Tests/four.mjs", str(app / "Crate"), str(take)], check=True
        )
    if name in ("four", "fx", "flx10", "flx10-plus"):
        subprocess.run(
            [
                str(Path("target/release/replay-check.exe").resolve(strict=True)),
                str(app / "Crate"),
                str(take),
                str(take / "replayed.json"),
            ],
            check=True,
        )
    if name == "flx10-plus":
        assert report["partMove"] and report["dual"] and report["repeatReleased"]
        assert report["inputBus"] and report["micBus"] and report["dryGuard"]
        assert report["oneStart"] and report["faderDefaultOff"] and report["liveGuard"]
        assert read(take, "replayed")["worst_absolute_sample_difference"] < 0.000001
    if name == "flx10-restart":
        assert (
            report["audioDisarmed"]
            and report["reviewLocked"]
            and report["faderRemembered"]
        )
        assert report["original"] == read(profile, "flx10-plus")["take"]
        subprocess.run(
            ["node", "Tests/controller-plus.mjs", str(profile), str(app / "Crate")],
            check=True,
        )
    if name == "flx10":
        assert report["deckLayers"] == [1, 2, 3, 4]
        assert report["effects"] == list(range(14))
        assert report["private"]["master"] == 0 and report["private"]["phones"] > 0
        assert report["packets"] > 100 and report["screenCommands"] > 90
        assert report["learning"] and report["restartPending"]
        assert (take / "replayed.json").exists()
    if name == "flx10-resume":
        assert (
            report["reviewLocked"] and report["restored"] and report["nativeRestored"]
        )
        assert report["original"] == read(profile, "flx10")["take"]
        subprocess.run(["node", "Tests/controller.mjs", str(profile)], check=True)
    if name == "fx":
        assert read(take, "replayed")["entry_jumps_ABCD"] == [1, 0, 0, 0]
        assert len(report["rows"]) == 4 and len(report["stages"]) == 7
        assert (
            report["privateCue"]["master"] == 0 and report["privateCue"]["phones"] > 0
        )
    if name == "four":
        assert read(take, "replayed")["entry_jumps_ABCD"] == [1, 1, 2, 1]
        assert report["custom"] and report["switchedPanes"] == [4, 2, 3, 1]
        assert report["cueBurst"] and report["dragUpdates"] == 102
    if name == "restore":
        four = read(profile, "four")
        assert report["restored"] == four["independent"]
        assert report["original"] == four["take"]
        check = read(profile / "Takes" / four["take"], "four-check")
        for i, side in enumerate("1234"):
            assert report["first" + side] == check["passages"][i][0][0]
    if name == "preview":
        decks = report["loaded"]["view"]["board"]["decks"]
        assert len(decks) == 8 and len({d["id"] for d in decks[:4]}) == 4
        assert [d["starts"] for d in decks] == [1, 1, 1, 0, 0, 0, 0, 0]
        assert all(not d["length"] and not d["playing"] for d in decks[4:])
        for part in (
            "header",
            ".stacked",
            ".mixer",
            ".crate",
            ".deck.a",
            ".deck.b",
            ".deck.c",
            ".deck.d",
        ):
            box = report["boxes"][part]
            assert max(box["extraWidth"], box["extraHeight"]) <= 2, (part, box)
        subprocess.run(
            [
                "ffmpeg",
                "-y",
                "-v",
                "error",
                "-nostdin",
                "-sseof",
                "-1.4",
                "-i",
                str(profile / "preview.mp4"),
                "-frames:v",
                "1",
                str(images / "Performance.png"),
            ],
            check=True,
        )
    for field in regions:
        if field in report:
            assert not report[field]["overflow"], "overflow in " + field
            assert not report[field]["obscured"], "covered controls in " + field
    print("PASS", name, flush=True)


failed = []
for scenario in sys.argv[3:] or [
    "preview",
    "four",
    "restore",
    "small",
    "instruments",
    "fx",
    "importxml",
    "relink",
]:
    try:
        run(scenario)
    except Exception as exc:
        print("FAIL", scenario, repr(exc), flush=True)
        failed.append(scenario)
if failed:
    raise RuntimeError(", ".join(failed))
