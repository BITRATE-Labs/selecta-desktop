"""Judge a method that says which files hold the same recording.

  python score.py files BENCH SET files.tsv
  python score.py score BENCH SET found.jsonl
  python score.py run   BENCH SET COMMAND...     {files} and {out} are filled in
  python score.py lock  BENCH                    fix the lists by their hashes
  python score.py test                           check the scorer itself

BENCH is a folder outside the repository. README.md describes its three lists
and what a method writes. Only `run` starts anything; nothing reads the music.
"""

import argparse
import collections
import datetime
import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile
import time

LISTS = ["files.jsonl", "links.jsonl", "relations.jsonl"]
CUE = 0.001  # a cue carried over within this many seconds is right
LOST = 0.010  # and beyond this, in the wrong place


def rows(path):
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def solve(low, high, too_low):
    for _ in range(200):
        mid = (low + high) / 2
        low, high = (mid, high) if too_low(mid) else (low, mid)
    return high


def tail(k, n, p):
    """Chance of at most k in n, each with probability p."""
    if p <= 0:
        return 1.0
    if p >= 1:
        return float(k >= n)
    logs = [
        math.lgamma(n + 1) - math.lgamma(i + 1) - math.lgamma(n - i + 1)
        + i * math.log(p) + (n - i) * math.log1p(-p)
        for i in range(k + 1)
    ]
    top = max(logs)
    return min(1.0, math.exp(top) * sum(math.exp(v - top) for v in logs))


def highest(k, n, sure=0.95):
    """One-sided exact upper bound on a share, after k in n."""
    if n == 0 or k >= n:
        return 1.0
    return solve(k / n, 1.0, lambda p: tail(k, n, p) > 1 - sure)


def lowest(k, n, sure=0.95):
    return 1 - highest(n - k, n, sure)


class Bench:
    def __init__(self, folder, name, why=None):
        folder = Path(folder)
        lock = folder / "LOCK.json"
        if lock.exists():
            for file, sha in json.loads(lock.read_text("utf-8")).items():
                if digest(folder / file) != sha:
                    raise SystemExit(f"{file} is not the list that was locked")
        if name.startswith("held-out"):
            if not lock.exists():
                raise SystemExit("Lock the lists before the held-out set is used")
            if not why:
                raise SystemExit('Held out. Pass --open "why" to spend a look at it')
            with open(folder / "held-out-looks.log", "a", encoding="utf-8") as f:
                f.write(f"{datetime.datetime.now().isoformat()}\t{name}\t{why}\n")
        self.files = {f["id"]: f for f in rows(folder / LISTS[0]) if name in f["sets"]}
        if not self.files:
            raise SystemExit(f"No files in {name}")
        self.links = {}
        for link in rows(folder / LISTS[1]):
            if link["a"] in self.files and link["b"] in self.files:
                self.links[link["a"], link["b"]] = link
        here = {f["recording"] for f in self.files.values()}
        self.relations = {
            tuple(sorted((r["a"], r["b"]))): r
            for r in rows(folder / LISTS[2])
            if r["a"] in here and r["b"] in here
        }

    def manifest(self, path):
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            for i in sorted(self.files):
                f.write(f"{i}\t{self.files[i]['path']}\n")


def place(found, t):
    """Where the method puts moment t of a in b, or None if it declines."""
    if found.get("segments"):
        for start, end, offset, rate in found["segments"]:
            if start <= t <= end:
                return offset + rate * t
        return None
    if found.get("offset") is None:
        return None
    return found["offset"] + found.get("rate", 1) * t


def turned(found):
    """The same answer with a and b exchanged."""
    out = dict(found, a=found["b"], b=found["a"])
    if found.get("segments"):
        out["segments"] = [
            [o + r * s, o + r * e, -o / r, 1 / r] for s, e, o, r in found["segments"]
        ]
    elif found.get("offset") is not None:
        rate = found.get("rate", 1)
        out.update(offset=-found["offset"] / rate, rate=1 / rate)
    return out


def errors(link, found):
    """Seconds of error once a second, less what the truth itself can't fix."""
    wrong, declined = [], 0
    for start, end, offset, rate in link.get("segments") or []:
        edge = min(0.1, (end - start) / 4)
        steps = max(2, int(end - start))
        for i in range(steps + 1):
            t = start + edge + (end - start - 2 * edge) * i / steps
            at = place(found, t)
            if at is None:
                declined += 1
            else:
                wrong.append(max(0.0, abs(at - offset - rate * t) - link.get("wobble", 0)))
    return wrong, declined


def share(k, n):
    return dict(found=k, of=n, share=round(k / n, 4) if n else None, at_least=round(lowest(k, n), 4) if n else None)


def quantile(sorted_values, q):
    return sorted_values[min(len(sorted_values) - 1, int(q * len(sorted_values)))]


def score(bench, answers):
    same, other = {}, {}
    for r in answers:
        if r["a"] not in bench.files or r["b"] not in bench.files or r["a"] == r["b"]:
            raise SystemExit(f"Unknown pair {r['a']} {r['b']}")
        if (r["b"], r["a"]) in bench.links:
            r = turned(r)
        pair = r["a"], r["b"]
        if r["link"] == "same":
            same[pair] = r
        elif r["link"] == "version":
            other[pair] = r
        else:
            raise SystemExit(f"Unknown link {r['link']}")
    recording = {i: f["recording"] for i, f in bench.files.items()}

    # Every pair of files from different recordings is a comparison.
    # `uncertain` relations count for nothing, either way.
    sizes = collections.Counter(recording.values())
    n = len(bench.files)
    pairs = (n * n - sum(v * v for v in sizes.values())) // 2
    recordings = len(sizes) * (len(sizes) - 1) // 2
    for (a, b), r in bench.relations.items():
        if r["label"] == "uncertain":
            pairs -= sizes[a] * sizes[b]
            recordings -= 1
    false, review = collections.defaultdict(list), []
    suggested, doubtful = collections.Counter(), set()
    for table in (same, other):
        for pair, r in table.items():
            key = tuple(sorted(recording[i] for i in pair))
            if key[0] == key[1]:
                continue
            known = bench.relations.get(key, {"label": "different", "kind": "unrelated"})
            if table is same:
                if known["label"] == "uncertain":
                    doubtful.add(key)
                else:
                    false[key].append(pair)
                review.append(dict(r, truth=known["label"], kind=known["kind"], paths=[bench.files[i]["path"] for i in pair]))
            elif known["label"] != "uncertain":
                suggested[known["label"], key] += 1

    hard = collections.defaultdict(lambda: [0, 0, 0])
    for key, r in bench.relations.items():
        if r["label"] != "uncertain":
            row = hard[r["label"], r["kind"]]
            row[0] += 1
            row[1] += key in false
            row[2] += (r["label"], key) in suggested or key in false
    hard_pairs = sum(r[0] for r in hard.values())
    hard_false = sum(r[1] for r in hard.values())

    kinds = collections.defaultdict(lambda: dict(n=0, hit=0, right=0, near=0, lost=0, part=0, none=0, err=[]))
    for pair, link in bench.links.items():
        k = kinds[link["level"], link["type"]]
        k["n"] += 1
        found = same.get(pair)
        if not found:
            continue
        k["hit"] += 1
        wrong, declined = errors(link, found)
        if not wrong:
            k["none"] += 1
            continue
        worst = max(wrong)
        k["err"].append(worst)
        k["right" if worst <= CUE else "near" if worst <= LOST else "lost"] += 1
        k["part"] += declined > 0
    found = {}
    for (level, kind), k in sorted(kinds.items()):
        err = sorted(k.pop("err"))
        found[f"{level} {kind}"] = dict(
            share(k["hit"], k["n"]),
            cues_right=k["right"], cues_near=k["near"], cues_wrong=k["lost"], cues_partly=k["part"], cues_refused=k["none"],
            error_ms=dict(median=round(quantile(err, 0.5) * 1e3, 3), p95=round(quantile(err, 0.95) * 1e3, 3), worst=round(err[-1] * 1e3, 3)) if err else None,
        )
    total = {
        level: share(sum(k["hit"] for (l, _), k in kinds.items() if l == level), sum(k["n"] for (l, _), k in kinds.items() if l == level))
        for level in sorted({l for l, _ in kinds})
    }
    file_links = sum(map(len, false.values()))
    touched = len({r for key in false for r in key})
    return dict(
        files=n, recordings=len(sizes),
        false_links=dict(
            # Copies of one recording fail together, so pairs of recordings are
            # the honest count. The file count shows what a person would meet.
            recording_pairs=recordings, false=len(false),
            per_million=round(len(false) / max(1, recordings) * 1e6, 3),
            per_million_at_most=round(highest(len(false), recordings) * 1e6, 3),
            file_pairs=pairs, false_files=file_links,
            files_per_million=round(file_links / max(1, pairs) * 1e6, 3),
            # Pairs share recordings, so they aren't independent draws either.
            # This bound treats each recording as one draw.
            recordings_touched=touched,
            recordings_touched_at_most=round(highest(touched, len(sizes)), 5),
        ),
        hard=dict(
            pairs=hard_pairs, false=hard_false, at_most=round(highest(hard_false, hard_pairs), 5),
            by_kind={f"{a} {b}": dict(pairs=v[0], false=v[1], noticed=v[2]) for (a, b), v in sorted(hard.items())},
        ),
        versions_suggested_for_unrelated=sum(1 for (label, key) in suggested if label == "different" and key not in bench.relations),
        linked_uncertain=len(doubtful),
        found=total, by_type=found,
        cues_wrong=sum(k["lost"] for k in kinds.values()),
    ), review


def show(r):
    f, h = r["false_links"], r["hard"]
    print(f"{r['files']} files, {r['recordings']} recordings, {f['recording_pairs']:,} pairs of recordings")
    print(f"FALSE LINKS {f['false']}: {f['per_million']} per million, at most {f['per_million_at_most']} (95%)")
    print(f"  as files: {f['false_files']} in {f['file_pairs']:,}. Recordings touched: {f['recordings_touched']}, at most {f['recordings_touched_at_most']:.3%}")
    print(f"  hard pairs: {h['false']} of {h['pairs']}, at most {h['at_most']:.2%}")
    for name, k in h["by_kind"].items():
        print(f"    {name:42} {k['false']:4} false of {k['pairs']:5}  noticed {k['noticed']}")
    print(f"  not counted: {r['linked_uncertain']} links between recordings whose label is uncertain")
    print(f"CUES IN THE WRONG PLACE {r['cues_wrong']}")
    for level, k in r["found"].items():
        print(f"FOUND {level}: {k['found']} of {k['of']} = {k['share']:.1%}, at least {k['at_least']:.1%}")
    print(f"  {'type':26}{'found':>12}{'share':>8}{'at least':>9}{'right':>7}{'near':>6}{'wrong':>6}{'none':>6}  worst error, median/95%/max ms")
    for name, k in r["by_type"].items():
        e = k["error_ms"]
        print(f"  {name:26}{k['found']:>6}/{k['of']:<5}{k['share']:>8.1%}{k['at_least']:>9.1%}{k['cues_right']:>7}{k['cues_near']:>6}{k['cues_wrong']:>6}{k['cues_refused']:>6}  " + (f"{e['median']} / {e['p95']} / {e['worst']}" if e else "-"))


def judge(bench, out, seconds=None):
    result, review = score(bench, rows(out))
    if seconds is not None:
        result["seconds"] = round(seconds, 1)
    show(result)
    Path(f"{out}.score.json").write_text(json.dumps(result, indent=1), "utf-8")
    with open(f"{out}.review.jsonl", "w", encoding="utf-8") as f:
        f.writelines(json.dumps(r, ensure_ascii=False) + "\n" for r in review)
    print(f"Every false or uncertain link, with its files: {out}.review.jsonl")


def refused(work):
    try:
        work()
    except SystemExit:
        return
    raise AssertionError("this should have been refused")


def test():
    assert abs(highest(0, 1000) - (1 - 0.05 ** (1 / 1000))) < 1e-9
    assert abs(highest(1, 20) - 0.21611) < 1e-4 and lowest(20, 20) == 1 - highest(0, 20)
    with tempfile.TemporaryDirectory() as folder:
        folder = Path(folder)
        files = [dict(id=i, path=i, recording=r, sets=["tune", "held-out"]) for i, r in [("a", "A"), ("a2", "A"), ("a3", "A"), ("b", "B"), ("c", "C"), ("d", "D")]]
        links = [
            dict(a="a", b="a2", level="B", type="pad", segments=[[0, 60, 2, 1]]),
            dict(a="a", b="a3", level="B", type="skip", segments=[[0, 30, 0, 1], [31, 60, -1, 1]]),
        ]
        relations = [dict(a="B", b="A", label="version", kind="edit"), dict(a="C", b="D", label="uncertain", kind="?")]
        for name, data in zip(LISTS, (files, links, relations)):
            (folder / name).write_text("\n".join(map(json.dumps, data)), "utf-8")
        bench = Bench(folder, "tune")
        r, _ = score(bench, [
            dict(a="a2", b="a", link="same", offset=-2),  # right, the other way round
            dict(a="a3", b="a", link="same", offset=0, rate=1),  # right until the skip
            dict(a="c", b="d", link="same", offset=0),  # uncertain, so not counted
            dict(a="b", b="a2", link="same", offset=0),
            dict(a="b", b="a", link="version"),
        ])
        # Four recordings make six pairs, one of them uncertain.
        assert r["false_links"]["recording_pairs"] == 5 and r["false_links"]["file_pairs"] == 11
        assert r["linked_uncertain"] == 1
        assert r["false_links"]["false"] == 1 == r["hard"]["false"] == r["cues_wrong"]
        assert r["found"]["B"]["found"] == 2 and r["by_type"]["B pad"]["cues_right"] == 1
        assert abs(r["by_type"]["B skip"]["error_ms"]["worst"] - 1000) < 1
        whole = score(bench, [dict(a="a", b="a3", link="same", segments=links[1]["segments"])])[0]
        assert whole["by_type"]["B skip"]["cues_right"] == 1
        whole = score(bench, [turned(dict(a="a", b="a3", link="same", segments=links[1]["segments"]))])[0]
        assert whole["by_type"]["B skip"]["cues_right"] == 1
        refused(lambda: Bench(folder, "held-out", "no lock yet"))
        lock(folder)
        refused(lambda: Bench(folder, "held-out"))
        Bench(folder, "held-out", "the scorer's own check")
        (folder / LISTS[1]).write_text("", "utf-8")
        refused(lambda: Bench(folder, "tune"))
    print("The scorer agrees with its own examples")


def lock(folder):
    folder = Path(folder)
    if (folder / "LOCK.json").exists():
        raise SystemExit("Already locked")
    (folder / "LOCK.json").write_text(json.dumps({n: digest(folder / n) for n in LISTS}, indent=1), "utf-8")


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--open", metavar="WHY")
    p.add_argument("do", choices=["files", "score", "run", "lock", "test"])
    p.add_argument("bench", nargs="?")
    p.add_argument("set", nargs="?")
    p.add_argument("rest", nargs=argparse.REMAINDER)
    a = p.parse_args()
    if a.do == "test":
        return test()
    if a.do == "lock":
        return lock(a.bench)
    bench = Bench(a.bench, a.set, a.open)
    if a.do == "files":
        bench.manifest(a.rest[0])
    elif a.do == "score":
        judge(bench, a.rest[0])
    else:
        folder = Path(a.bench) / "runs" / f"{a.set}-{datetime.datetime.now():%Y%m%d-%H%M%S}"
        folder.mkdir(parents=True)
        files, out = folder / "files.tsv", folder / "found.jsonl"
        bench.manifest(files)
        began = time.monotonic()
        subprocess.run([x.replace("{files}", str(files)).replace("{out}", str(out)) for x in a.rest], check=True)
        judge(bench, out, time.monotonic() - began)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
