"""Negative controls for the captured room mix. Alter memory only."""
from array import array
from pathlib import Path
import runpy
import sys

clock = runpy.run_path(str(Path(__file__).with_name("clock-rates.py")))


def rejects(home, report, side, reason, **readers):
    try:
        clock["inspect"](home, report, side, **readers)
    except AssertionError as error:
        assert reason in str(error), error
        return str(error)
    raise AssertionError("Missed injected " + reason)


def check(folder, role, side):
    home = folder / role
    report = clock["read"](home / f"{folder.name}-{role}.json")
    clock["inspect"](home, report, side)
    device = home / "device.f32"
    data = array("f", device.read_bytes())
    shift = round(report["rate"] * 0.0005)
    channel = 2 + side
    data[channel::4] = array("f", [0]) * shift + data[channel::4][:-shift]
    error = rejects(home, report, side, "cue offset", read_device=lambda _: data.tobytes())
    print(role, report["rate"], "Hz, rejected", shift, "late cue frames", error)

    def late_master(path):
        samples = array("f", clock["pcm"](path))
        right = samples[1::2]
        # Keep the stop intact so only the onset and phase are wrong.
        stop = len(right) - next(i for i, x in enumerate(reversed(right)) if x)
        right[:stop] = array("f", [0]) * 12 + right[:stop - 12]
        samples[1::2] = right
        return samples.tobytes()

    rejects(home, report, side, "first sample missing", read_master=late_master)
    print(role, "rejected 12 late master frames")


if __name__ == "__main__":
    for i, name in enumerate(("host", "friend")):
        check(Path(sys.argv[1]) / "rates-44", name, i)
