"""Scoring fixtures only. No music, classifier, database or private cache needed."""
from pathlib import Path
import runpy
import unittest

score = runpy.run_path(str(Path(__file__).with_name("grid-score.py")))
coverage = runpy.run_path(str(Path(__file__).with_name("cue-coverage.py")))
step = 24_000  # 120 BPM at 48 kHz
pickup = 4 * step
drop = pickup + 64 * step


def example(cues, estimates=(drop,), missing=False, late=0, tests=10, bpm=120):
    reference = {
        "index": 1, "group": "club", "changes": False, "bpm": 120,
        "frames": drop + 8 * step, "cues": cues,
        "points": [[pickup + i * step + (1441 if i < late else 0), 1 + i % 4]
                   for i in range(tests)],
    }
    prediction = {
        "bpm": bpm, "grid": pickup,
        "pulse": 1, "downbeat": 1, "recommended": True,
        "cues": [{"at": position} for position in estimates],
    }
    row = score["compare"](reference, None if missing else prediction)
    return score["metrics"]([row])


class Scoring(unittest.TestCase):
    def test_partial_cues_only_measure_known_times(self):
        ref = {"frames": drop + step, "bpm": 120, "cues": [pickup, drop]}
        sparse = [{"at": pickup, "kind": "intro"}, {"at": drop, "kind": "drop"}]
        other = [{"at": pickup, "kind": "change"}, {"at": drop, "kind": "break"},
                 {"at": pickup + 8 * step, "kind": "drop"}]
        for rows in (sparse, other):
            result = coverage["score_rows"](ref, rows)
            self.assertEqual(result["primaryMatches"], 2)
            self.assertEqual(result["referenceCues"], 2)
            self.assertEqual(result["primaryRows"], len(rows))

    def test_each_point_can_only_be_used_once(self):
        m = example([drop - 100, drop + 100])
        for key in ("atPip", "nearPip"):
            self.assertEqual(m[key], 1, key)
        self.assertEqual(m["editMeanCoverage"], .5)
        self.assertEqual(example([drop], [drop - 1, drop + 1])["atPip"], 1)

    def test_reference_tolerance_before_rounding_for_display(self):
        self.assertEqual(example([drop + step // 2])["atPip"], 1)
        self.assertEqual(example([drop + step // 2 + 1])["atPip"], 0)
        # A slightly slower estimate cannot make a late suggestion count.
        self.assertEqual(example([drop + step // 2 + 1], bpm=119.96)["atPip"], 0)

    def test_delayed_bass_only_counts_an_additional_distinct_hit(self):
        bass = drop + 4 * step
        ref = {"bpm": 120, "frames": bass + step, "cues": [drop, bass]}
        rows = [{"at": drop, "bass_at": bass}]
        result = coverage["score_rows"](ref, rows)
        self.assertEqual((result["primaryMatches"], result["eitherMatches"]), (1, 2))
        self.assertEqual(result["editsHelpedByBass"], 1)
        self.assertEqual(coverage["score_rows"](ref, rows + [{"at": bass}])["extraBassRows"], 0)
        ref["cues"] = [bass + step // 2 + 1]
        self.assertEqual(coverage["score_rows"](ref, rows)["eitherMatches"], 0)

    def test_grid_inputs_are_separate_from_tempo_scoring(self):
        ref = {"frames": drop + step, "cues": [drop], "bpm": 120, "down": pickup,
               "changes": False, "group": "fast"}
        rows = [{"at": drop}]
        detected = {"bpm": 60, "cues": rows}
        scored = coverage["summarize"]([ref], [detected], [rows])["all"]
        self.assertEqual(scored["audio"]["eitherMatches"], 0)
        self.assertEqual(scored["savedGrid"]["eitherMatches"], 1)
        self.assertEqual(scored["every64OnSavedGrid"]["eitherMatches"], 1)

    def test_coverage_threshold(self):
        self.assertEqual(example([], late=1, tests=10)["down"], 1)
        self.assertEqual(example([], late=1, tests=9)["beat"], 0)
        self.assertEqual(example([], late=2, tests=19)["down"], 0)

    def test_abstention_and_incompatible_tempo(self):
        for m in [example([drop], missing=True), example([drop], bpm=60)]:
            self.assertEqual(m["memoryPoints"], 1)
            self.assertEqual(m["atPip"], 0)
            self.assertEqual(m["editMeanCoverage"], 0)
        self.assertIsNone(example([])["editMeanCoverage"])


if __name__ == "__main__":
    unittest.main()
