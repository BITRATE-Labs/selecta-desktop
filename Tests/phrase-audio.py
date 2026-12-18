"""Make three versions of each original study. Move only the first bass entrance.

Pass a fresh output directory. The detector gets unlabelled energy bins. The
score and the three files' PCM are independent of the analysis. The second
drop always has its bass on beat one. Report misses as well as agreements.
"""
from argparse import ArgumentParser
from array import array
from functools import lru_cache
from math import ceil, exp, pi, sin
from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory
import hashlib
import json
import subprocess
import sys
import wave

# Arrangement, rate, tempo, pickup in seconds, extra bars before the first section.
STUDIES = [
    ("Copper Sky", 48000, 174, 0.233, 0),
    ("No Rush", 44100, 128, 0.425, 0),
    ("Half Step", 44100, 172.5, 0.318, 5),
]
CLOCK = 48000
TAU = 2 * pi


def tone(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def bar_synth(rate, bpm, root):
    """Short original patterns. Keep every note relative to the scored downbeat."""
    spb = 60 / bpm
    house = bpm < 150
    notes = [0, 7, 10, -2, 0, 3, 7, 5]
    length = ceil(4 * spb * rate) + 1

    @lru_cache(None)
    def bar(cycle, full, with_bass, rise):
        stream = array("h")
        rng = Random(258 + cycle)
        previous = 0
        root_hz = tone(root + [0, 3, -4, -2][cycle])
        melody = [tone(root + 36 + n) for n in notes]
        for i in range(length):
            t = i / rate
            q = t / spb
            over = q % 1
            beat = int(q)
            sixteenth = int(q * 4) % 16
            n = rng.random() * 2 - 1
            white, previous = n - previous, n
            if house:
                kt = over * spb
            else:
                kt = (q - 2.5 if q >= 2.5 else q) * spb
            drum = 0.61 * sin(TAU * (49 * kt + 2.8 * (1 - exp(-61 * kt)) + 0.04))
            kick = (drum + 0.12 * white * exp(-230 * kt)) * exp(-23 * kt)
            st = ((q + 1) % 2) * spb
            snare = (0.22 * sin(TAU * 191 * st) + 0.31 * n) * exp(-22 * st)
            ht = (q % 0.25) * spb
            hat = white * (0.089 if sixteenth % 4 == 2 else 0.028) * exp(-76 * ht)
            if rise:
                hat += n * 0.16 * (q / 4) ** 2 * exp(-31 * ht)
            nt = (q % 0.5) * spb
            note = (int(q * 2) + cycle * 2) % 8
            lead = sin(TAU * nt * melody[note]) * min(1, 200 * nt) * exp(-12 * nt)
            lead *= (0.13 if full else 0.045) * (0.58 if note % 2 else 1)
            phase = TAU * root_hz * t
            chord = sin(4 * phase) + sin(6 * phase + 0.34) * 0.65
            lift = min(1, t * 16, max(0, (4 * spb - t) * 9))
            chord *= lift * (0.058 if full else 0.031) * (0.8 - 0.2 * sin(TAU * q))
            bass = 0
            if with_bass:
                sweep = 0.6 + 0.4 * sin(TAU * q)
                voice = sin(phase) + 0.33 * sweep * sin(2 * phase + sin(phase))
                bass = 0.4 * voice * min(1, kt * 18) * (1 - 0.4 * exp(-15 * st))
            fade = min(1, max(0, (4 * spb - t) * 210))
            mono = kick + snare + chord + bass
            pan = -1 if beat % 2 else 1
            for side in (-1, 1):
                y = mono + hat * (1 + 0.16 * side) + lead * (1 + pan * side * 0.27)
                x = round(y * 16200 * fade)
                assert -32768 <= x <= 32767
                stream.append(x)
        if sys.byteorder == "big":
            stream.byteswap()
        return stream.tobytes()

    return bar


def save(path, rate, pcm):
    with wave.open(str(path), "wb") as wav:
        wav.setparams((2, 2, rate, 0, "NONE", ""))
        wav.writeframes(pcm)


def meter(pcm):
    """Average energy in each 1/24 beat slice of the excerpt. Fixed scale."""
    source = array("h", pcm)
    if sys.byteorder == "big":
        source.byteswap()
    bins = 24 * 24
    def where(i):
        return 2 * ((len(source) // 2) * i // bins)
    return [round((sum(x*x for x in source[where(i):where(i+1)]) /
                   (where(i+1) - where(i))) ** 0.5) for i in range(bins)]


def make(out, index, study):
    title, rate, bpm, pickup, extra = study
    frames_per_beat = rate * 60 / bpm
    first = round(pickup * rate)
    render = bar_synth(rate, bpm, [26, 31, 29][index])
    def beat(n):
        return first + round(frames_per_beat * n)

    at = 4 * (extra + 16)
    previous = None
    files = []
    for wait in [0, 4, 8]:
        buf = bytearray(first * 4)
        for i in range(extra + 80):
            number = i - extra
            full = number >= 0 and number // 16 % 2 == 1
            low = full and 4 * i >= at + wait
            part = render((number // 2) % 4, full, low, number in (15, 47))
            n = beat(i * 4 + 4) - beat(i * 4)
            buf.extend(part[: n * 4])
            assert len(buf) == beat(4 * i + 4) * 4
        if previous is not None:
            begin, end = beat(at + wait - 4) * 4, beat(at + wait) * 4
            assert buf[:begin] == previous[:begin] and buf[end:] == previous[end:]
            assert buf[begin:end] != previous[begin:end]
        previous = buf
        path = out / f"{title} {wait}.wav"
        save(path, rate, buf)
        cut = out / f"study-{index}-{wait}.wav"
        excerpt = buf[beat(at - 8) * 4 : beat(at + 16) * 4]
        save(cut, rate, excerpt)
        files.append(dict(
            title=title, rate=rate, bpm=bpm, pickupFrames=first, extraBars=extra,
            phraseBeat=at, waitBeats=wait, excerpt=cut.name, file=path.name,
            sha256=hashlib.sha256(buf).hexdigest(), envelope=meter(excerpt),
            excerptSha256=hashlib.sha256(cut.read_bytes()).hexdigest(),
        ))
    return files


def assess(item, prediction):
    def frame(n):
        source = item["pickupFrames"] + round(item["rate"] * 60 / item["bpm"] * n)
        return round(source * CLOCK / item["rate"])

    def passage(at, delay):
        phrase, bass = frame(at), frame(at + delay)
        candidates = prediction["cues"] if prediction else []
        cue = min(candidates, key=lambda c: abs(c["at"] - phrase), default=None)
        match = bool(cue and abs(cue["at"] - phrase) <= CLOCK * 0.03)
        hit = cue.get("bass_at", cue["at"]) if cue and cue["kind"] == "drop" else None
        return dict(phrase=phrase, bass=bass, nearest=cue, phraseMatch=match,
                    bassMatch=hit is not None and abs(hit - bass) <= CLOCK * 0.03)

    item["analysis"] = prediction
    item["first"] = passage(item["phraseBeat"], item["waitBeats"])
    item["second"] = passage(item["phraseBeat"] + 128, 0)
    item["firstBeat"] = frame(0)
    item["firstBeatMatch"] = bool(prediction and abs(prediction["grid"] - frame(0)) <= CLOCK * 0.03)


def pickups(out, items, spec, exe, run):
    """Change the leading silence without changing the audio inside a phrase.

    Shift whole bins only. Keep duration constant by trimming or extending
    the very end. The expected kick uses the actual shift after rounding.
    """
    offsets = (None, .02, .09, .22, .5, .7, .8, .84, .85, .86, .88, .90,
               .92, .94, .96, .98, 1.02, 1.06, 1.14, 1.28, 2.1, 2.84, 3.2)
    cases = []
    with TemporaryDirectory(dir=out) as temp:
        folder = Path(temp)
        for row, (i, frames, stride) in zip(items, spec, strict=True):
            source = (out / f"{i}.bins").read_bytes()
            assert len(source) == 4 * ceil(frames / stride)
            first = row["firstBeat"]
            step = 60 * CLOCK / row["bpm"]
            rows = []
            expected = []
            for j, fraction in enumerate(offsets):
                by = 0 if fraction is None else round((fraction * step - first) / stride)
                assert 0 <= first + by * stride < frames
                if by >= 0:
                    shifted = bytes(4 * by) + source
                else:
                    shifted = source[-4 * by:] + bytes(-4 * by)
                (folder / f"{j}.bins").write_bytes(shifted[:len(source)])
                rows.append([j, frames, stride])
                expected.append(first + by * stride)

            predictions = run(rows, "--detect", folder=folder)
            for target, line in zip(expected, predictions, strict=True):
                guess = json.loads(line)
                delta = guess["grid"] - target if guess else None
                cases.append(dict(
                    index=i, lead_ms=round(target * 1000 / CLOCK, 3),
                    d_beats=round(delta / step) if guess else None,
                    correct=bool(guess and abs(delta) <= CLOCK * .03),
                    deltaMs=round(delta * 1000 / CLOCK, 3) if guess else None,
                    recommended=bool(guess and guess["recommended"]),
                    bpm=guess["bpm"] if guess else None,
                    confidence=round(guess["downbeat"], 5) if guess else None,
                ))
    result = dict(exe=hashlib.sha256(exe.read_bytes()).hexdigest(), cases=cases)
    (out / "pickups.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf8")
    print("First beats within 30 ms:", sum(r["correct"] for r in cases), "of", len(cases))
    return cases


def main(out, check):
    out.mkdir(parents=True)
    exe = Path("target/release/examples/rhythm-lab.exe").resolve(strict=True)
    items = [case for i, study in enumerate(STUDIES) for case in make(out, i, study)]

    def run(rows, *args, folder=out):
        data = "".join(json.dumps(row) + "\n" for row in rows)
        return subprocess.check_output(
            [str(exe), str(folder), *args], input=data, text=True, timeout=120,
        ).splitlines()

    lengths = run([[i, str(out / row["file"])] for i, row in enumerate(items)])
    spec = [list(map(int, s.split())) for s in lengths]
    assert len(spec) == len(items) == 9
    assert all(i == j and n > 0 and stride > 0 for j, (i, n, stride) in enumerate(spec))
    for row, result in zip(items, run(spec, "--detect"), strict=True):
        assess(row, json.loads(result))
        a, b, p = row["first"], row["second"], row["analysis"]
        print(row["title"], row["waitBeats"], (p or {}).get("bpm"),
              a["nearest"], a["phraseMatch"], a["bassMatch"], b["bassMatch"], flush=True)
    report = dict(clock=CLOCK, toleranceMs=30, cases=items)
    (out / "scores.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf8")
    view = Path(__file__).with_name("phrase-view.html").read_text(encoding="utf8")
    encoded = json.dumps(report, separators=(",", ":")).replace("<", "\\u003c")
    assert view.count("/*STUDY_RESULTS*/") == 1
    (out / "Phrases.html").write_text(view.replace("/*STUDY_RESULTS*/", encoded), encoding="utf8")
    trials = pickups(out, items, spec, exe, run)
    if check:
        bad = [
            (item["title"], item["waitBeats"]) for item in items
            if not item["firstBeatMatch"]
            or abs(item["analysis"]["bpm"] - item["bpm"]) > .01
            or any(not item[key]["phraseMatch"] or not item[key]["bassMatch"]
                   for key in ("first", "second"))
        ]
        wrong = [case for case in trials
                 if not case["correct"] or abs(case["bpm"] - items[case["index"]]["bpm"]) > .01]
        if bad or wrong:
            raise SystemExit(f"Check phrases {bad}, pickup variations {len(wrong)}. See {out}")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("out", type=Path, help="new directory for the nine studies")
    parser.add_argument("--check", action="store_true", help="fail on any missed timing or tempo")
    args = parser.parse_args()
    main(args.out.resolve(), args.check)
