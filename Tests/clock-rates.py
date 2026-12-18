"""Two packaged Windows processes with separate files and virtual output rates."""

from array import array
import json
import math
from pathlib import Path
import sys
import wave
from pressure import check_load, under_load
from room_lab import digest, pcm, read, run_desktops, same_audio


# Left carries one source. Right carries the other. The two independent tones
# stay present between beat markers, so a gap or a repeated kick is detectable.
def source(home, side):
    rate, frequency = ((44100, 498), (48000, 1002))[side]
    values = array("h")
    for n in range(rate // 2):
        t = n / rate
        kick = math.sin(math.pi * t / 0.050) ** 2 if t < 0.050 else 0
        v = round(32767 * (0.09 + 0.60 * kick) * math.cos(math.tau * t * frequency))
        values.extend((0, v) if side else (v, 0))
    target = home / "Input/Calibrate.wav"
    target.parent.mkdir(parents=True)
    with wave.open(str(target), "wb") as f:
        f.setparams((2, 2, rate, 0, "NONE", "not compressed"))
        f.writeframes(values.tobytes() * 32)
    return digest(target.read_bytes())


def beats(channel, rate):
    # Centroid of strong energy within each 50 ms pulse. Do not use the
    # transport log to decide where the audio peaks should be.
    centers = []
    last = -rate
    total = weighted = 0.0
    for frame, value in enumerate(channel):
        if abs(value) < 0.16:
            continue
        if frame - last > rate // 10 and total:
            centers.append(weighted / total / rate)
            weighted = total = 0.0
        energy = value**2
        total += energy
        weighted += frame * energy
        last = frame
    if total:
        centers.append(weighted / total / rate)
    assert len(centers) >= 11, centers
    for a, b in zip(centers, centers[1:]):
        assert abs(b - a - 0.5) < 0.004, ("gap or extra kick", a, b)
    return centers


def distance(a, b):
    return max(min(abs(y - x) for x in a) for y in b)


def carrier_marks(channel, rate, hz, pulses):
    # The compressor pulls the energy centroid of a loud kick forward.
    # Gain cannot move a zero crossing. Count from the first audible sample,
    # with no transport timestamps. Both tones have whole cycles per beat.
    start = next(i for i, x in enumerate(channel) if x > 0.02)
    cycle = round(hz * 0.025 - 0.25)
    offset = 0.025 - (cycle + 0.25) / hz
    marks = []
    for i in range(start + 1, len(channel)):
        a, b = channel[i - 1], channel[i]
        if a > 0 >= b:
            if cycle == 0:
                crossing = (i - 1 + a / (a - b)) / rate
                marks.append(crossing + offset)
                if len(marks) == len(pulses):
                    break
                cycle = hz // 2
            cycle -= 1
    assert len(marks) == len(pulses), "missing carrier cycles"
    assert abs(marks[0] - 0.025 - start / rate) < 0.0001, "late first cycle"
    assert all(abs(a - b) < 0.002 for a, b in zip(marks, pulses)), "pulse left carrier"
    return marks


def carrier(values, at, rate, hz):
    begin = round((at + 0.1) * rate)
    length = round(0.25 * rate)
    band = values[begin : begin + length]
    # Independently count the carrier cycles away from transients.
    count = sum(1 for a, b in zip(band, band[1:]) if a <= 0 < b)
    assert abs(count / 0.25 - hz) < 6, (count, hz)
    return count


def inspect(home, r, side, *, read_master=pcm, read_device=Path.read_bytes):
    rate = r["rate"]
    assert (
        r["ok"]
        and r["starts"] == [1, 1]
        and r["cues"] == [side == 0, side == 1, False, False]
    )
    assert r["misses"] == r["late"] == r["duringPlay"] == 0 and r["bytes"] > 0, r
    assert (r["positions"][0] - r["positions"][1]) % 24000 == 0
    folder = home / "Takes" / r["take"]
    assert not (folder / "output-holds.json").exists()
    master = read_master(folder / "master.wav")
    at = read(folder / "room.json")["origin"]
    events = [json.loads(s) for s in (folder / "moves.jsonl").read_text().splitlines()]

    def event(i, op):
        matches = [
            e["at"]
            for e in events
            if e["change"]["side"] == i and e["change"]["op"] == op
        ]
        assert len(matches) == 1, (op, matches)
        return matches[0]

    a, b, gain = event(0, "play"), event(1, "play"), event(1, "fader")
    assert a < b < gain and (b - a) % 24000 == 0 and (gain - b) % 24000 == 0
    stop_a, stop_b = event(0, "pause"), event(1, "pause")
    assert stop_a == stop_b and (stop_a - a) % 24000 == 0
    assert gain < stop_a < a + 16 * 48000
    assert r["stopped"] == [stop_a - a, stop_b - b]
    raw = array("f", master)
    native = [beats(raw[i::2], 48000) for i in (0, 1)]
    for i, key in enumerate((a, gain)):
        assert len(native[i]) == (stop_a - key) // 24000
        voice = raw[i::2]
        assert not any(voice[stop_a:]), "audio after the shared stop"
        assert not any(voice[:key]), "master leaked before deck " + str(i + 1)
        assert max(map(abs, voice[key : key + 2400])) > 0.3, "lost first attack"
        assert abs(voice[key]) > 0.02, "first sample missing"
        marks = carrier_marks(voice, 48000, [498, 1002][i], native[i])
        for j, t in enumerate(marks):
            assert abs(t - key / 48000 - j * 0.5 - 0.025) < 0.0002, (i, j, t)
        carrier(voice, native[i][0], 48000, [498, 1002][i])
    assert distance(native[0], native[1]) < 0.0002
    device = array("f", read_device(home / "device.f32"))
    blocks = read(home / "device-blocks.json")
    assert sum(n for n, _ in blocks) * 4 == len(device)
    sizes = {n for n, _ in blocks}
    assert sizes == ({220, 221} if rate == 44100 else {240}), sizes
    streams = [device[i::4] for i in range(4)]
    assert not any(streams[3 - side]), "remote headphones leaked"
    left, right, phones = [beats(streams[i], rate) for i in (0, 1, 2 + side)]
    assert [len(left), len(right)] == list(map(len, native))
    cued = round((gain - b) / 24000)
    assert len(phones) == (len(right) + cued if side else len(left))
    # Compare like-for-like envelopes on the master, and use phase for
    # comparisons between the processed master and the dry local cue.
    phase = [
        carrier_marks(streams[i], rate, [498, 1002][i % 2], pulses)
        for i, pulses in zip((0, 1, 2 + side), (left, right, phones))
    ]
    cue_difference = distance(phase[2], phase[side])
    assert cue_difference < 0.0001, ("cue offset", cue_difference)
    assert distance(phase[0], phase[1]) < 0.00025, "carrier offset"
    assert abs(phones[0] - left[0] - ((b - a) / 48000 if side else 0)) < 0.004
    skew = distance(left, right)
    assert skew < 0.00025, ("beat offset", skew)
    for i, kicks in enumerate([left, right]):
        carrier(streams[i], kicks[0], rate, [498, 1002][i])
        # No 10 ms silent windows in the middle of the continuous tone.
        voice = streams[i][round(kicks[0] * rate) : round(kicks[-1] * rate)]
        rms = [
            sum(v * v for v in voice[k : k + rate // 100]) / (rate // 100)
            for k in range(0, len(voice) - rate // 100, rate // 100)
        ]
        assert min(rms) > 0.0006, "gap in continuous tone"
    summary = dict(
        rate=rate,
        blocks=sorted(sizes),
        device_frames=len(streams[0]),
        beats=[len(left), len(right)],
        monitor_beats=len(phones),
        monitor_worst_phase_skew_us=round(cue_difference * 1e6, 3),
        cue_only_beats=cued if side else 0,
        playback_worst_pair_skew_us=round(skew * 1e6, 2),
        master_worst_pair_skew_us=round(distance(*native) * 1e6, 2),
        received_bytes=r["bytes"],
        start_frames=[at + a, at + b],
        entry_frame=at + gain,
        stop_frame=at + stop_a,
        device_sha=digest(device.tobytes()),
        recorder_sha=digest(master),
        output_ratio=[min(b[1] for b in blocks), max(b[1] for b in blocks)],
    )
    return summary, (at, master)


def with_load(path, app, names, test):
    return under_load(
        path, app,
        lambda: run_desktops(path, app, names, test, {}, timeout=110),
        lambda _: [path / name / "device.f32" for name in names],
    )


def run(root, app, check_only=False, loaded=False):
    results = {}
    expected = digest((app / "Selecta.exe").read_bytes())
    saved = root / "clock-rates.json"
    if check_only:
        assert read(saved)["exe"] == expected, (
            "Device capture was made with a different executable"
        )
    for test in ("rates-44", "rates-48"):
        path = root / test
        names = ["host", "friend"]
        if not check_only:
            assert not path.exists(), (
                "Use a fresh folder or --check-only for a completed trial"
            )
            edits = [source(path / name, i) for i, name in enumerate(names)]
            report = (
                with_load(path, app, names, test)
                if loaded
                else run_desktops(path, app, names, test, {}, timeout=110)
            )
        else:
            edits = [
                digest((path / name / "Input/Calibrate.wav").read_bytes())
                for name in names
            ]
            report = {
                name: read(path / name / (test + "-" + name + ".json"))
                for name in names
            }
        checks = {}
        recordings = {}
        for i, name in enumerate(names):
            r = report[name]
            assert edits[i] == r["edit"] and r["edits"] == edits
            checks[name], recordings[name] = inspect(path / name, r, i)
            print(
                test,
                name,
                checks[name]["rate"],
                checks[name]["beats"],
                checks[name]["playback_worst_pair_skew_us"],
                "us",
                flush=True,
            )
        assert checks["host"]["start_frames"] == checks["friend"]["start_frames"]
        assert checks["host"]["stop_frame"] == checks["friend"]["stop_frame"]
        checks["identical"] = same_audio(recordings)
        assert checks["identical"]["frames"] > 48000 * 8
        print("identical room audio", checks["identical"], flush=True)
        if loaded or (check_only and (path / "load.json").exists()):
            load = read(path / "load.json")
            check_load(load, expected)
            checks["load"] = load
        results[test] = checks
    detail = dict(
        exe=expected,
        source_rates=[44100, 48000],
        delay_ms=[13, 47],
        room_hz=48000,
        simulated_devices=True,
        results=results,
    )
    if check_only:
        assert read(saved) == detail, (
            "Device report no longer matches the captured samples"
        )
    else:
        saved.write_text(json.dumps(detail, indent=2) + "\n")
    return detail


if __name__ == "__main__":
    assert sys.argv[3:] in ([], ["--check-only"], ["--loaded"])
    run(
        Path(sys.argv[1]).resolve(),
        Path(sys.argv[2]).resolve(strict=True),
        check_only="--check-only" in sys.argv[3:],
        loaded="--loaded" in sys.argv[3:],
    )
