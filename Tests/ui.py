"""Drive only Selecta's isolated WebView and record only its client area."""

from release_path import APP_PATH
import ctypes as C
from ctypes import wintypes as W
import hashlib
import json
import pathlib
import subprocess
import sys
import time
from lab_window import (
    Info,
    rect,
    getdc,
    freedc,
    newdc,
    bitmap,
    select,
    freeobj,
    deldc,
    capture,
    getbits,
    getpid,
    window,
)

Path = pathlib.Path
root = Path(sys.argv[1]).resolve()
scenario = sys.argv[2]
assert scenario in (
    "fresh",
    "resume",
    "preview",
    "small",
    "four",
    "restore",
    "response",
    "probe",
    "controls",
    "instruments",
    "fx",
    "flx10",
    "flx10-resume",
    "flx10-plus",
    "flx10-restart",
    "flx-models",
    "flx-models-resume",
    "importxml",
    "relink",
)
exe = Path(sys.argv[3] if len(sys.argv) > 3 else f"{APP_PATH}/Selecta.exe").resolve()
assert exe.is_file()
root.mkdir(parents=True, exist_ok=True)
out = root / (scenario + ".json")
assert not out.exists(), "Use a fresh trial"
if scenario == "flx10-plus":
    # This virtual ASIO test compares exact gains on all eight channels.
    # Keep the master neutral and carry this choice into the restart test.
    # Missing fields count as an older profile and get the current headroom,
    # clip and Auto gain, which change every level on the bus.
    with (root / "decks.json").open("x", encoding="utf-8") as settings:
        neutral = {
            "compressor": False,
            "makeup": 0,
            "headroom": 0,
            "clip": False,
            "rider": False,
        }
        json.dump({"output": neutral}, settings)


def hashes():
    return {
        x.name: hashlib.sha256(x.read_bytes()).hexdigest()
        for area in ("Input", "Imports")
        for x in (root / area).glob("*")
        if x.is_file()
    }


before = hashes()


class Recorder:
    def __init__(self, h):
        self.h = h
        area = W.RECT()
        assert rect(h, C.byref(area))
        self.w = w = area.right
        self.hgt = y = area.bottom
        assert w > 200 and y > 200
        self.dc = getdc(h)
        self.mem = newdc(self.dc)
        self.bmp = bitmap(self.dc, w, y)
        self.prev = select(self.mem, self.bmp)
        self.data = C.create_string_buffer(w * y * 4)
        self.info = Info(C.sizeof(Info), w, -y, 1, 32)
        self.time = []
        path = root / (scenario + ".mp4")
        self.rec = subprocess.Popen(
            [
                "ffmpeg",
                "-v",
                "error",
                "-nostdin",
                "-f",
                "rawvideo",
                "-pixel_format",
                "bgra",
                "-video_size",
                f"{w}x{y}",
                "-framerate",
                "12",
                "-i",
                "pipe:0",
                "-vf",
                "pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-c:v",
                "libx264",
                "-threads",
                "2",
                "-preset",
                "veryfast",
                "-crf",
                "14",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "+faststart",
                str(path),
            ],
            stdin=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )

    def sample(self):
        pid = W.DWORD()
        getpid(self.h, C.byref(pid))
        if pid.value != proc.pid:
            return
        t = time.perf_counter_ns() / 1e6
        if not capture(self.h, self.mem, 3):
            return
        select(self.mem, self.prev)
        ok = getbits(self.mem, self.bmp, 0, self.hgt, self.data, C.byref(self.info), 0)
        self.prev = select(self.mem, self.bmp)
        if ok:
            self.time.append(
                [len(self.time), round(t, 2), round(time.perf_counter_ns() / 1e6, 2)]
            )
            self.rec.stdin.write(self.data)

    def finish(self):
        self.rec.stdin.close()
        self.rec.wait(timeout=20)
        select(self.mem, self.prev)
        freeobj(self.bmp)
        deldc(self.mem)
        freedc(self.h, self.dc)
        (root / (scenario + "-frames.json")).write_text(json.dumps(self.time))
        print("Window", self.w, self.hgt, "frames", len(self.time))


proc = subprocess.Popen([str(exe), "--lab", str(root), scenario], cwd=exe.parent)
start = time.perf_counter()
rec = None
wall_clock = time.time_ns() / 1e6 - time.perf_counter_ns() / 1e6
(root / (scenario + "-wall.json")).write_text(json.dumps({"offset": wall_clock}))
try:
    while proc.poll() is None:
        t = time.perf_counter()
        if t - start > 100:
            raise TimeoutError("Isolated UI did not exit")
        if rec is None:
            h = window(proc.pid)
            if h and t - start > 0.95:
                rec = Recorder(h)
        if rec:
            rec.sample()
        time.sleep(max(0.001, 1 / 12 - (time.perf_counter() - t)))
finally:
    if proc.poll() is None:
        proc.terminate()
        proc.wait()
    if rec:
        rec.finish()
assert hashes() == before, "Source files changed"
if not out.exists():
    if (root / "launch-error.txt").exists():
        print((root / "launch-error.txt").read_text())
    raise RuntimeError(f"No test report. Exit code {proc.returncode}")
report = json.loads(out.read_text(encoding="utf8"))
if scenario == "probe":
    state = report["loaded"]["audio"]
    print(
        "Default audio",
        state["detail"],
        "running",
        state["running"],
        "separate cue",
        state["separate"],
    )
    assert (
        state["running"]
        and not state["separate"]
        and report["loaded"]["view"]["at"] > 0
    )
    assert not any(d["playing"] for d in report["loaded"]["view"]["board"]["decks"])
else:
    print(json.dumps(report, indent=2)[:3000])
assert report.get("ok"), report.get("error")
(root / (scenario + "-sources.json")).write_text(json.dumps(before, indent=2))
