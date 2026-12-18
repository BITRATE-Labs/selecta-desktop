"""Opt-in read-only grid comparison. This never runs in the app or CI.
Run with the reader venv. The local measurement cache under work contains
anonymous energy envelopes and timing labels. Never ship that directory.
"""
from pathlib import Path
from collections import Counter
import argparse
import hashlib
import json
import logging
import math
import os
import shutil
import subprocess
import tempfile
import warnings

warnings.simplefilter("ignore")
logging.disable(logging.CRITICAL)
from pyrekordbox import AnlzFile

QUOTAS = {"fast": 240, "club": 60, "mid": 48, "other": 36}


def bucket(v):
    if 160 <= v < 191:
        return "fast"
    if 116 <= v < 139:
        return "club"
    if 139 <= v < 160:
        return "mid"
    return "other"


def stable_key(text):
    return hashlib.sha256(("selecta-measure-v1/" + text).encode()).digest()


def grid(ref, library, stage):
    if not ref or ":" in ref or ".." in ref or ref.startswith(("/", "\\")):
        return None
    src = library / "share" / ref
    if not src.is_file() or src.suffix.upper() != ".DAT":
        return None
    tmp = stage / "ANLZ0000.DAT"
    shutil.copyfile(src, tmp)
    tag = AnlzFile.parse_file(tmp).get_tag("PQTZ")
    if not tag:
        return None
    beats = tag.content.entries
    if len(beats) < 64:
        return None
    first = next((b for b in beats[:4] if b.beat == 1), None)
    if not first or not 5000 <= first.tempo <= 24500:
        return None
    # Report disagreements with variable grids separately. These labels
    # never enter feature extraction or tempo selection.
    return {
        "bpm": first.tempo / 100,
        "down": first.time * 48,
        "changes": max(abs(b.tempo - first.tempo) for b in beats) > 5,
        "points": [[b.time * 48, b.beat] for b in beats[::17] if 1 <= b.beat <= 4],
    }


def candidates(stage, library, reader):
    def state():
        return {p.name: (p.stat().st_size, p.stat().st_mtime_ns)
                for p in [library / n for n in ("master.db", "master.db-wal", "master.db-shm")]
                if p.is_file()}

    stamps = state()
    assert "master.db" in stamps
    for name in stamps:
        shutil.copyfile(library / name, stage / name)
    assert stamps == state(), "Source changed during snapshot, retry"
    subprocess.run([str(reader), str(stage)], check=True, timeout=160, stdout=subprocess.DEVNULL)
    shelf = json.loads((stage / "library.json").read_text(encoding="utf8"))
    assert shelf["schema"] == 1
    items = shelf["items"]
    order = sorted(shelf["analysis"].keys(), key=stable_key)
    for code in order:
        item = items[code]
        f = item["fields"]
        path = Path(f.get("Location", ""))
        if not path.is_absolute() or len(path.drive) != 2:
            continue
        try:
            if not 110 <= float(f.get("TotalTime", "0")) <= 420:
                continue
            group = bucket(float(f.get("AverageBpm", "0")))
        except ValueError:
            continue
        family = f.get("Artist", "") + "/" + f["Name"].split("(")[0]
        family = stable_key("".join(x for x in family.casefold() if x.isalnum()))
        cues = sorted(set(c["at"] for c in item.get("cues", []) if c["at"] > 48000))
        yield group, family, path, shelf["analysis"][code], cues


def run(args):
    root = args.run.resolve()
    assert Path("work").resolve() in root.parents
    root.mkdir(parents=True, exist_ok=False)
    library = Path(os.environ["APPDATA"]) / "Pioneer" / "rekordbox"
    counts, failures = Counter(), Counter()
    seen, seen_energy = set(), set()
    index = 0
    # Limit near duplicates by family. Half of each tempo/cue group is
    # reserved in advance and never used for tuning.
    quota = {(g, cued): math.ceil(n * args.scale / 2)
             for g, n in QUOTAS.items() for cued in (False, True)}
    with tempfile.TemporaryDirectory(dir="work", prefix="selecta-library-") as tmp:
        stage = Path(tmp).resolve()
        pool = list(candidates(stage, library, args.reader.resolve(strict=True)))
        with subprocess.Popen([str(args.extract.resolve(strict=True)), str(root)],
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              text=True, encoding="utf8") as proc, \
                (root / "reference.jsonl").open("x", encoding="utf8") as labels:
            try:
                for group, family, path, ref, cues in pool:
                    key = (group, bool(cues))
                    if counts[key] >= quota[key] or family in seen:
                        continue
                    if not path.is_file():
                        failures["missing"] += 1
                        continue
                    try:
                        reference = grid(ref, library, stage)
                    except Exception:
                        failures["grid_error"] += 1
                        continue
                    if reference is None:
                        failures["no_reference"] += 1
                        continue
                    before = path.stat()
                    print(json.dumps([index, str(path)]), file=proc.stdin, flush=True)
                    i, length, stride = map(int, proc.stdout.readline().split())
                    assert index == i
                    now = path.stat()
                    assert (before.st_size, before.st_mtime_ns) == (now.st_size, now.st_mtime_ns)
                    if not length:
                        failures["unsupported"] += 1
                        continue
                    bins = root / f"{index}.bins"
                    energy = hashlib.sha256(bins.read_bytes()).digest()
                    if energy in seen_energy:
                        failures["duplicate"] += 1
                        bins.unlink()
                        continue
                    seen_energy.add(energy)
                    seen.add(family)
                    row = {"index": index, "group": group, "stride": stride, "frames": length,
                           "set": "validation" if counts[key] % 2 else "development",
                           "cues": [c for c in cues if c < length], **reference}
                    print(json.dumps(row), file=labels, flush=True)
                    counts[key] += 1
                    index += 1
                    if index % 24 == 0:
                        print("Measured", index, "edits", dict(counts), flush=True)
                    if index >= sum(quota.values()):
                        break
            finally:
                proc.stdin.close()
                proc.wait(timeout=60)
                assert proc.returncode == 0
    print("Measured", index, dict(counts), "skips", dict(failures), flush=True)
    assert index > 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("run", type=Path)
    parser.add_argument("reader", type=Path)
    parser.add_argument("extract", type=Path)
    parser.add_argument("--scale", type=float, default=1)
    run(parser.parse_args())
