"""Private Program picture, dismissal and handoff to a loopback-only stream."""
import importlib.util
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import time

spec = importlib.util.spec_from_file_location(
    "broadcast", Path(__file__).with_name("broadcast-output.py")
)
broadcast = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broadcast)
s = broadcast.s


def frames(lab, venue):
    started = time.monotonic()
    number, samples = 0, []
    while time.monotonic() - started < 35:
        current = lab.ask("small", venue=venue)
        if current and current > number:
            number = current
            lab.ask("small", venue=venue, keep=True)
            data = (lab.root / "small").read_bytes()
            n, w, h = struct.unpack_from("<III", data)
            assert (w, h) == ((640, 360) if venue == "simple" else (960, 540))
            begin = 16 + n % 2 * w * h * 4
            row = data[begin + 16 * w * 4:begin + w * h * 4:388]
            if max(row) - min(row) > 16:
                if not samples:
                    print(venue, "First picture in", round((time.monotonic() - started) * 1000), "ms", flush=True)
                samples.append(row)
                if len(set(samples)) >= 4:
                    return
        time.sleep(0.05)
    raise AssertionError((lab.ask(), number, len(samples), len(set(samples))))


def warm(lab, venue):
    scene = s.layout(venue)
    for zone in scene["zones"]:
        if zone["content"] == "show":
            zone.update(content="shader", scene="liquid")
    s.show(lab, venue, scene)
    ticket = lab.ask("preview", venue=venue)
    assert isinstance(ticket, int), ticket
    frames(lab, venue)
    [page] = lab.ask()
    assert page["venue"] == venue and page["pages"] == 1 and page["senders"] == 0, page
    assert lab.ask("report_cast") == {"stream": None, "spout": [None, None], "pages": 1}
    return ticket


def start_local(lab, ticket):
    port = broadcast.port()
    cmd = ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-listen", "1",
           "-i", f"rtmp://127.0.0.1:{port}/live/probe", "-c", "copy", "-f", "null", "-"]
    receiver = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        time.sleep(0.5)
        assert receiver.poll() is None
        start = time.monotonic()
        assert lab.ask("cast", port=port, venue="simple", kbps=3000) is None
        lab.ask("dismiss", id=ticket)
        ready = broadcast.wait(lab, "local handoff", broadcast.live, 42)
        elapsed = round((time.monotonic() - start) * 1000)
        assert ready["pages"] == 1 and ready["spout"] == [None, None], ready
        broadcast.wait(lab, "first second of video", lambda v: v["stream"]["transport"]["video_sent"] >= 30, 15)
        [page] = lab.ask()
        assert page["pages"] == 1 and page["senders"] == 0, page
        print("Same page handed off in", elapsed, "ms, no Spout sender", flush=True)
    finally:
        lab.ask("cast")
        if receiver.poll() is None:
            receiver.terminate()
        receiver.wait(5)
        print(receiver.stderr.read()[:400], flush=True)


def main():
    lab = s.Lab(Path(sys.argv[1]).resolve(strict=True))
    try:
        token = warm(lab, "orbit")
        lab.ask("dismiss", id=token)
        assert not lab.ask()
        token = warm(lab, "simple")
        start_local(lab, token)
        assert not lab.ask()
        print("Both previews moved and all pages closed.")
    finally:
        lab.close()
        shutil.rmtree(s.WORK, ignore_errors=True)


if __name__ == "__main__":
    main()
