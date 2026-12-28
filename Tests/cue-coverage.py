"""Compare cue positions for fresh audio and an existing straight library grid.

Only the second run receives the reference tempo and first downbeat. Both use
the original waveform measurements. Neither sees the saved cue positions.
Saved times are partial reference points. Their event types are unknown, and
an unlabelled point is not evidence of a false positive. Extra rows are
reported separately to make changes in marker density visible.
"""

import argparse
import json
from pathlib import Path
import runpy
import subprocess

scorer = runpy.run_path(str(Path(__file__).with_name("grid-score.py")))


def score_rows(reference, rows):
    """A later bass row is a second choice. Count each reference at most once."""
    cues = reference["cues"]
    beat = 2_880_000 / reference["bpm"]
    assert cues == sorted(set(cues))
    primary = sorted(set(point["at"] for point in rows))
    late = {point["bass_at"] for point in rows if "bass_at" in point}
    all_points = sorted(set(primary) | late)
    assert all(0 <= pos < reference["frames"] for pos in all_points)

    def hits(marks):
        return scorer["hit_count"](cues, marks, beat / 2)

    matched = hits(primary)
    both = hits(all_points)
    assert matched <= both <= len(cues)
    return {
        "edits": 1,
        "withCues": int(bool(cues)),
        "referenceCues": len(cues),
        "primaryRows": len(primary),
        "extraBassRows": len(all_points) - len(primary),
        "primaryMatches": matched,
        "eitherMatches": both,
        "editsMatched": int(both > 0),
        "editsHelpedByBass": int(both > matched),
    }


def measure(detector, cache, refs, mode):
    fields = ["index", "frames", "stride"]
    if mode == "--saved-grid":
        fields += ["bpm", "down"]
    spec = "".join(json.dumps([r[k] for k in fields]) + "\n" for r in refs)
    proc = subprocess.run(
        [detector, cache, mode],
        input=spec,
        text=True,
        timeout=150,
        stdout=subprocess.PIPE,
        check=True,
    )
    return [json.loads(line) for line in proc.stdout.splitlines()]


def summarize(refs, detected, saved):
    totals = {}
    for reference, estimate, given in zip(refs, detected, saved, strict=True):
        good_tempo = bool(
            estimate and abs(estimate["bpm"] - reference["bpm"]) <= 0.050001
        )
        fresh = score_rows(reference, estimate["cues"] if estimate else [])
        # Match the published detection comparison, whose tempo agreement
        # rule counts tempo misses in the denominator only.
        if not good_tempo:
            for key in (
                "primaryMatches",
                "eitherMatches",
                "editsMatched",
                "editsHelpedByBass",
            ):
                fresh[key] = 0
        fresh["tempoMisses"] = int(not good_tempo)
        linked = score_rows(reference, given or [])
        fixed = scorer["grid_marks"](
            reference["down"], 2_880_000 / reference["bpm"], 64, reference["frames"]
        )
        repeated = score_rows(
            reference, [{"at": at} for at in fixed if at < reference["frames"]]
        )
        groups = ["all"]
        if not reference["changes"]:
            groups.append("steady")
        if reference["group"] == "fast":
            groups.append("fast")
        for group in groups:
            dest = totals.setdefault(group, {})
            for method, metrics in (
                ("audio", fresh),
                ("savedGrid", linked),
                ("every64OnSavedGrid", repeated),
            ):
                counts = dest.setdefault(method, {})
                for k, v in metrics.items():
                    counts[k] = counts.get(k, 0) + v
    return totals


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    parser.add_argument(
        "--detector", type=Path, default=Path("target/release/examples/rhythm-lab.exe")
    )
    args = parser.parse_args()
    labels = (args.cache / "reference.jsonl").read_text(encoding="utf-8")
    refs = list(map(json.loads, labels.splitlines()))
    assert len(refs) == len({row["index"] for row in refs})
    output = {}
    for part in ("development", "validation"):
        rows = [row for row in refs if row["set"] == part]
        assert rows
        detected = measure(args.detector, args.cache, rows, "--detect")
        saved = measure(args.detector, args.cache, rows, "--saved-grid")
        output[part] = summarize(rows, detected, saved)
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
