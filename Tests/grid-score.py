"""Score a fixed subset after running audio-only detection in a child process."""
import argparse
import json
from pathlib import Path
import statistics
import subprocess
import time


def phase(n, cycle=1):
    return (n + cycle/2) % cycle - cycle/2


def pct(rows, q):
    if not rows:
        return None
    return sorted(rows)[round((len(rows)-1)*q)]


def covered(offsets):
    """At least 90% inside 30 ms. Rounding a percentile index can pass 8/9."""
    return bool(offsets) and 10 * sum(abs(x) <= 30 for x in offsets) >= 9 * len(offsets)


def hit_count(cues, marks, tolerance):
    """Consume each position once. Compare in frames, before display rounding."""
    available = iter(marks)
    mark = next(available, None)
    total = 0
    for cue in cues:
        while mark is not None and mark < cue - tolerance:
            mark = next(available, None)
        if mark is None:
            break
        if mark <= cue + tolerance:
            total += 1
            mark = next(available, None)
    return total


def grid_marks(grid, beat, offset, span, frames):
    beat_index = offset % span
    while grid + beat_index * beat < frames:
        yield round(grid + beat_index * beat)
        beat_index += span


def metrics(scores):
    n = len(scores)
    valid = [s for s in scores if s.get("tempo")]
    cues = [d for s in scores for d in s["cues"]]
    marked=[s for s in scores if s["cues"]]
    return {
        "withCues":len(marked),
        "editsWithCueMatch":sum(s["atPip"]>0 for s in marked),
        "editMeanCoverage":round(statistics.mean(s["atPip"]/len(s["cues"]) for s in marked),4) if marked else None,
        "editsWithCueAndGrid":sum(s["down"] for s in marked),
        "editsWithCueAndTempo":sum(s["tempo"] for s in marked),
        "n": n, "answered": sum(int(s["answered"]) for s in scores),
        "bpm": len(valid), "beat": sum(s["beat"] for s in scores),
        "down": sum(s["down"] for s in scores),
        "stable": sum(s["stable"] for s in scores),
        "auto": sum(s["auto"] for s in scores),
        "autoDown": sum(s["auto"] and s["down"] for s in scores),
        "offset_ms_median": pct([s["median"] for s in valid], .5),
        "abs_offset_p90": pct([abs(s["median"]) for s in valid], .90),
        "memoryPoints": len(cues),
        **{key: sum(s[key] for s in scores)
           for key in ("at64", "at16", "atPip", "nearPip")},
        "marks": sum(s["marks"] for s in scores),
        "late_bass": sum(s["late"] for s in scores),
    }


def compare(r, result):
    row = {"index":r["index"], "group":r["group"], "stable":not r["changes"],
           "answered":bool(result),"bpm":r["bpm"],"tempo":False,"beat":False,
           "down":False,"auto":False,"cues":[None]*len(r["cues"]),
           "pred":[None]*len(r["cues"]),"marks":0,"late":0,
           "at64":0,"at16":0,"atPip":0,"nearPip":0}
    if result is None:
        return row
    step=2880000/result["bpm"]
    start=result["grid"]
    delay=[phase((start-t)/step)*step/48 for t,_ in r["points"]]
    bars=[phase((start-t)/step + b-1,4) for t,b in r["points"]]
    tempo=abs(result["bpm"]-r["bpm"])<=.050001
    beat=tempo and covered(delay)
    down=beat and covered([x*step/48 for x in bars])
    off=result["bar_offset"]*4+result["phrase_offset"]*16
    predictions=[m["at"] for m in result["cues"]]
    row.update(tempo=tempo,beat=beat,down=down,
               guess=result["bpm"],median=round(statistics.median(delay),2),
               p90=round(pct([abs(v) for v in delay],.9),2),
               bar=round(statistics.median(bars),3),marks=len(predictions),
               late=sum("bass_at" in m for m in result["cues"]),
               pulse=round(result["pulse"],4),downbeat=round(result["downbeat"],4),
               phrase=round(result["phrasing"],4),auto=result.get("recommended",False))
    if tempo:
        cues = r["cues"]
        assert sorted(set(cues)) == cues and sorted(set(predictions)) == predictions
        reference_beat = 2880000 / r["bpm"]
        for span in (16, 64):
            marks = grid_marks(start, step, off, span, r["frames"])
            row[f"at{span}"] = hit_count(cues, marks, reference_beat / 2)
        row["atPip"] = hit_count(cues, predictions, reference_beat / 2)
        row["nearPip"] = hit_count(cues, predictions, 8.5 * reference_beat)
        # Rounded distances below are only diagnostic, never used for counts.
        row["cues"]=[round(phase((c-start)/step-off,64),2) for c in cues]
        if predictions:
            row["pred"]=[round(min(abs(c-p)/step for p in predictions),2) for c in r["cues"]]
    return row


def run(args):
    data=args.run.resolve()
    cases=[r for r in map(json.loads,(data/"reference.jsonl").read_text().splitlines()) if r["set"]==args.part]
    start=time.perf_counter()
    assert {r["set"] for r in cases}=={args.part}
    assert len({r["index"] for r in cases})==len(cases)
    # Do not pass human reference labels to the detector.
    spec="".join(json.dumps([r["index"],r["frames"],r["stride"]])+"\n" for r in cases)
    results=subprocess.check_output([str(args.detector.resolve(strict=True)),str(data),"--detect"],
                                    input=spec,text=True,timeout=150)
    elapsed=time.perf_counter()-start
    predictions=list(map(json.loads,results.splitlines()))
    scores=[compare(r,p) for r,p in zip(cases,predictions,strict=True)]
    groups={"all":metrics(scores)}
    for key in ("fast","club","mid","other"):
        groups[key]=metrics([r for r in scores if r["group"]==key])
    groups["steady"]=metrics([r for r in scores if r["stable"]])
    for name,v in groups.items():
        print(name,*(str(k)+"="+str(v[k]) for k in
            ["n","answered","bpm","beat","down","auto","autoDown","offset_ms_median","abs_offset_p90","memoryPoints","at64","atPip","nearPip"]))
    print("Seconds",round(elapsed,2),"set",args.part)
    verdict={"groups":groups,"seconds":round(elapsed,3),"part":args.part,
       "criteria":{"tempo_bpm":.05,"grid_ms":30,"grid_coverage":.9,"cue_beats":.5,
                   "cue_matching":"one-to-one, full resolution, reference beat"}}
    (data/(args.tag+"-summary.json")).write_text(json.dumps(verdict,indent=2))
    (data/(args.tag+"-scores.json")).write_text(json.dumps(scores))
    (data/(args.tag+"-results.json")).write_text(json.dumps(predictions))


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("run",type=Path)
    parser.add_argument("tag")
    parser.add_argument("--detector",type=Path,default=Path("target/release/examples/rhythm-lab.exe"))
    parser.add_argument("--part",choices=["development","validation"],default="development")
    run(parser.parse_args())
