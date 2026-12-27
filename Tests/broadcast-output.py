"""Exercise real Stage, the master tap, Windows H.264/AAC and a Spout receiver.

Run after building the web assets and desktop test binary. Requires the same
Spout SDK as spout-output.py, FFmpeg and MediaMTX. Only loopback is bound.
Use an unused output directory. No OBS connection, credentials or audio device.

python Tests/broadcast-output.py <test.exe> <Spout SDK> <out> <mediamtx.exe> orbit 5000 15 --fps 60 --motion
"""

import argparse
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import re
import socket
import subprocess as sp
import time

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("spout", HERE / "spout-output.py")
s = importlib.util.module_from_spec(spec)
spec.loader.exec_module(s)


def parse():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("test", type=Path)
    parser.add_argument("sdk", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("server", type=Path)
    parser.add_argument("venue", choices=("simple", "orbit"))
    parser.add_argument("rate", type=int, choices=(2500, 3000, 3500, 5000))
    parser.add_argument("seconds", type=int)
    parser.add_argument(
        "--audio-rate", type=int, choices=(192, 256, 320),
        help="require this AAC bitrate on the tested Windows installation",
    )
    parser.add_argument("--fps", type=int, choices=(30, 60), default=30)
    parser.add_argument(
        "--callback-frames", type=int, default=480,
        choices=(480, 1024, 2048, 4096, 6144, 8192),
        help="master audio frames delivered together by the test driver",
    )
    parser.add_argument(
        "--motion", action="store_true",
        help="run a live shader and check that the decoded show moves",
    )
    parser.add_argument(
        "--soak", type=int, default=0, help="extra seconds with both outputs on"
    )
    parser.add_argument(
        "--transitions",
        action="store_true",
        help="change Spout rate, turn off, restore",
    )
    result = parser.parse_args()
    if (
        result.seconds < 7
        or result.soak < 0
        or (result.rate == 5000 and result.venue != "orbit")
    ):
        parser.error("Use at least 7 seconds and reserve 5000 for Orbit.")
    result.out = result.out.resolve()
    result.out.mkdir(parents=True)
    return result


def port():
    with socket.socket() as p:
        p.bind(("127.0.0.1", 0))
        return p.getsockname()[1]


@contextlib.contextmanager
def receiver(options):
    number = port()
    config = options.out / "loopback.yml"
    config.write_text(f"""logLevel: info
rtsp: no
rtmp: yes
rtmpAddress: 127.0.0.1:{number}
hls: no
webrtc: no
srt: no
moq: no
api: no
paths:
  live/probe:
""")
    with (options.out / "receiver.log").open("x") as log:
        proc = sp.Popen(
            [options.server.resolve(strict=True), config],
            cwd=options.out,
            stdout=log,
            stderr=sp.STDOUT,
        )
        try:
            time.sleep(0.6)
            assert proc.poll() is None, "Check receiver.log"
            yield number
        finally:
            if proc.poll() is None:
                proc.terminate()
            proc.wait(8)


def wait(lab, what, predicate, timeout=35):
    start = time.monotonic()
    while time.monotonic() - start < timeout:
        info = report(lab)
        if predicate(info):
            print(
                what, round(time.monotonic() - start, 3), json.dumps(info), flush=True
            )
            return info
        time.sleep(0.1)
    raise AssertionError((what, info))


def report(lab):
    info = lab.ask("report_cast")
    if info.get("stream") and info["stream"]["transport"].get("error"):
        raise RuntimeError(info)
    return info


def live(info):
    return info["stream"] and info["stream"]["transport"]["state"] == "live"


def sending(info):
    return any(a and a["sending"] for a in info["spout"])


def costs(lab):
    rows = {}
    for p in s.family(lab.p.pid):
        try:
            t = p.cpu_times()
            rows[p.pid] = t.user + t.system
        except s.psutil.Error:
            pass
    return rows


def measure(lab, options, name, seconds, expect_live=True, spout=False):
    start = last = time.monotonic()
    previous = report(lab)
    cpu = costs(lab)
    hold = 0
    with (options.out / (name + ".jsonl")).open("x") as log:
        while time.monotonic() - start < seconds:
            info = report(lab)
            now = time.monotonic()
            print(json.dumps(dict(at=now - start, value=info)), file=log, flush=True)
            assert info["pages"] == 1 and sending(info) == spout, info
            if expect_live:
                assert live(info), info
                sent = info["stream"]["transport"]["video_sent"]
                if sent != previous["stream"]["transport"]["video_sent"]:
                    hold = max(hold, now - last)
                    last = now
            else:
                assert info["stream"] is None
            previous = info
            time.sleep(0.25)
    elapsed = time.monotonic() - start
    used = sum(value - cpu[k] for k, value in costs(lab).items() if k in cpu)
    print(
        name,
        "threads",
        round(used / elapsed, 3),
        "longest sample interval",
        round(hold, 3),
        "done",
        json.dumps(info),
        flush=True,
    )
    assert not expect_live or max(hold, time.monotonic() - last) < 1, info


def check_motion(path):
    # Sample only the upper screens. The stamp, logo and moving deck meters
    # can all keep changing under an otherwise empty or frozen show.
    width, height = 80, 26
    size = width * height
    pixels = sp.check_output(
        [
            "ffmpeg", "-v", "error", "-nostdin", "-xerror", "-i", path,
            "-an", "-vf", f"fps=4,scale=96:54,crop={width}:{height}:8:6,format=gray",
            "-frames:v", "120", "-f", "rawvideo", "-",
        ],
        timeout=90,
    )
    assert len(pixels) >= 8 * size and len(pixels) % size == 0
    frames = [pixels[i:i + size] for i in range(0, len(pixels), size)]
    changes = [
        sum(abs(x - y) for x, y in zip(a, b)) / size
        for a, b in zip(frames, frames[1:])
    ]
    moving = sum(delta > 1 for delta in changes)
    print("Moving picture", path.stem, moving, "of", len(changes), flush=True)
    assert moving > len(changes) // 2, "The show was blank or still"


def inspect(path, options, seconds):
    fields = "stream=codec_name,profile,width,height,has_b_frames,sample_rate,channels:packet=pts_time,stream_index,flags,size"
    data = json.loads(
        sp.check_output(
            [
                "ffprobe",
                "-loglevel",
                "error",
                "-show_entries",
                fields,
                "-of",
                "json",
                path,
            ],
            timeout=60,
        )
    )
    video, audio = data["streams"]
    size = (1920, 1080) if options.rate == 5000 else (1280, 720)
    assert (
        video["codec_name"] == "h264"
        and video["has_b_frames"] == 0
        and (video["width"], video["height"]) == size
    ), video
    assert (
        audio["codec_name"] == "aac"
        and audio["profile"] == "LC"
        and audio["sample_rate"] == "48000"
        and audio["channels"] == 2
    ), audio
    vt, at = (
        [float(p["pts_time"]) for p in data["packets"] if p["stream_index"] == index]
        for index in (0, 1)
    )
    assert vt and at, (len(vt), len(at))
    keys = [
        float(p["pts_time"])
        for p in data["packets"]
        if not p["stream_index"] and "K" in p["flags"]
    ]

    def gap(ts):
        assert ts == sorted(ts)
        return round(max(b - a for a, b in zip(ts, ts[1:])) * 1000, 1)

    span = vt[-1] - vt[0]
    stats = dict(
        video=len(vt),
        audio=len(at),
        fps=round((len(vt) - 1) / span, 2),
        max_gap_ms=gap(vt),
        key_gap_ms=gap(keys),
        av_ms=round((at[-1] - vt[-1]) * 1000, 1),
        audio_gap_ms=gap(at),
        audio_kbps=round(
            sum(int(p["size"]) for p in data["packets"] if p["stream_index"] == 1)
            * 8 * 48 / (len(at) * 1024), 1
        ),
        kbps=round(sum(int(p["size"]) for p in data["packets"]) * 0.008 / span),
    )
    print("Decoded", path.stem, json.dumps(stats), flush=True)
    assert abs(stats["audio_kbps"] - options.audio_rate) < 8, stats
    assert (
        span >= seconds - 2 and 28.5 < stats["fps"] < 31 and stats["key_gap_ms"] < 1150
    ), stats
    assert (
        abs(stats["av_ms"]) < 125
        and stats["audio_gap_ms"] <= 26
        and stats["max_gap_ms"] < 250
    ), stats
    decoded = sp.run(
        [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-xerror",
            "-i",
            path,
            "-af",
            "silencedetect=n=-50dB:d=0.022,volumedetect",
            "-f",
            "null",
            "-",
        ],
        check=True,
        stderr=sp.PIPE,
        text=True,
        timeout=90,
    )
    volume = re.search(r"mean_volume: ([-.0-9]+) dB", decoded.stderr)
    assert volume and float(volume.group(1)) > -50, "No useful audio"
    # The test mix never rests. Valid packet timestamps can still hide a gap.
    assert "silence_start:" not in decoded.stderr, f"Unexpected silence in {path.name}"
    if options.motion:
        check_motion(path)


@contextlib.contextmanager
def capture(options, number, name, seconds):
    path = options.out / (name + ".mkv")
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-loglevel",
        "warning",
        "-i",
        f"rtmp://127.0.0.1:{number}/live/probe",
        "-map",
        "0:v",
        "-map",
        "0:a",
        "-t",
        str(seconds),
        "-c",
        "copy",
        path,
    ]
    with (options.out / (name + "-ffmpeg.log")).open("xb") as log:
        proc = sp.Popen(cmd, stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=log)
        try:
            yield
            assert proc.wait(25) == 0, "Check the FFmpeg log"
        finally:
            if proc.poll() is None:
                proc.terminate()
                proc.wait(10)
    inspect(path, options, seconds)


def transitions(options, lab, number):
    initial = next(item for item in report(lab)["spout"] if item)
    cycles = 4
    with capture(options, number, "transitions", 3 + 6 * cycles):
        time.sleep(3)
        for _ in range(cycles):
            for share, rate in [
                (True, 90 - options.fps),
                (False, options.fps),
                (True, options.fps),
            ]:
                lab.ask("share", venue=options.venue if share else None, rate=rate)
                wait(lab, "change", lambda v: live(v) and sending(v) == share, 4)
                time.sleep(2)
    final = report(lab)
    output = next(item for item in final["spout"] if item)
    assert output["senders"] == initial["senders"] + cycles, output
    assert output["devices"] == initial["devices"] == 1, output
    assert output["pages"] == initial["pages"] == 1, output
    assert final["stream"]["transport"]["retries"] == 0, final
    assert final["stream"]["transport"]["audio_dropped"] == 0, final


def run(options, lab, number):
    scene = s.layout(options.venue)
    if options.motion:
        for zone in scene["zones"]:
            if zone["content"] == "show":
                zone.update(content="shader", scene="liquid")
    s.show(lab, options.venue, scene)
    lab.ask("share", rate=options.fps)
    assert lab.ask(
        "cast", port=number, venue=options.venue, kbps=options.rate,
        frames=options.callback_frames,
    ) is None
    connected = wait(lab, "connected", live)
    selected = connected["stream"]["transport"]["audio_kbps"]
    assert selected in (192, 256, 320), connected
    if options.audio_rate is not None:
        assert selected == options.audio_rate, connected
    options.audio_rate = selected
    log = options.out / "receiver.log"
    wait(
        lab,
        "published",
        lambda v: live(v) and "is publishing" in log.read_text(errors="replace"),
    )
    duration = options.seconds
    with capture(options, number, "direct", duration - 1):
        measure(lab, options, "direct", duration)
    lab.ask("share", venue=options.venue, rate=options.fps)
    wait(lab, "both", lambda v: live(v) and sending(v))
    external = s.Receiver(
        "Selecta" if options.venue == "simple" else "Selecta Orbit", duration - 1
    )
    with capture(options, number, "dual", duration - 1):
        measure(lab, options, "dual", duration, spout=True)
    stats = s.summary(external.rows())
    print("Spout", stats, flush=True)
    assert stats.get("rate", 0) > options.fps * 0.85 and not stats["unreadable"], stats
    if options.transitions:
        transitions(options, lab, number)
    if options.soak:
        measure(lab, options, "soak", options.soak, spout=True)
        with capture(options, number, "late", duration - 1):
            measure(lab, options, "late", duration, spout=True)
    final = report(lab)["stream"]
    assert final["transport"]["silence"] == connected["stream"]["transport"]["silence"], final
    assert final["transport"]["audio_dropped"] == 0, final
    assert final["missed"] == connected["stream"]["missed"], final
    lab.ask("cast", port=None)
    wait(lab, "Spout only", lambda v: v["stream"] is None and sending(v))
    measure(lab, options, "spout", duration, False, True)
    lab.ask("share")
    assert report(lab)["pages"] == 0
    print("Both off", report(lab), flush=True)


def main():
    options = parse()
    s.build_receiver(options.sdk.resolve(strict=True))
    if s.TURN:
        s.take_turn()
    try:
        with receiver(options) as number:
            lab = s.Lab(options.test.resolve(strict=True), options.out)
            try:
                run(options, lab, number)
            finally:
                lab.close()
    finally:
        if s.TURN and (s.TURN / "owner.txt").read_text().startswith(
            str(os.getpid()) + " "
        ):
            (s.TURN / "owner.txt").unlink()
            s.TURN.rmdir()


if __name__ == "__main__":
    main()
