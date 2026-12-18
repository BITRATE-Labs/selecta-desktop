"""Bounded synthetic load on loopback, graphics and the software encoder.
Runs on generated local files only. No headset, capture device or Internet.
"""

from release_path import APP_PATH, app_argument
from contextlib import contextmanager
from pathlib import Path
import json
import runpy
import socket
import subprocess
import sys
import threading
import time

from motion import inspect
from room_lab import read, run_desktops


@contextmanager
def local_traffic(result):
    # On Windows socketpair creates a private TCP connection on loopback.
    source, receiver = socket.socketpair()
    done = threading.Event()
    sent = 0
    received = 0
    chunk = bytes(range(256)) * 512
    start = time.monotonic()

    def feed():
        nonlocal sent
        while not done.is_set() and time.monotonic() - start < 70:
            source.sendall(chunk)
            sent += len(chunk)
            done.wait(max(0, start + sent / 10_000_000 - time.monotonic()))
        source.shutdown(socket.SHUT_WR)

    def drain():
        nonlocal received
        while data := receiver.recv(262144):
            received += len(data)

    sender = threading.Thread(target=feed, daemon=True)
    reader = threading.Thread(target=drain, daemon=True)
    reader.start()
    sender.start()
    try:
        yield
    finally:
        running = sender.is_alive() and reader.is_alive() and time.monotonic() - start < 70
        done.set()
        sender.join(2)
        reader.join(2)
        source.close()
        receiver.close()
    elapsed = time.monotonic() - start
    assert running, "Loopback traffic ended before the recording"
    assert received == sent and elapsed > 10
    result["loopback"] = dict(
        megabits_per_second=round(received * 8e-6 / elapsed, 2),
        seconds=round(elapsed, 2),
        bytes=received,
    )


@contextmanager
def live_encoder(root, result):
    log = root / "encoder.log"
    command = [
        "ffmpeg",
        "-hide_banner",
        "-nostats",
        "-loglevel",
        "error",
        "-progress",
        "pipe:1",
        "-filter_threads",
        "1",
        "-re",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=1920x1080:r=60",
        "-t",
        "70",
        "-an",
        "-c:v",
        "libx264",
        "-threads",
        "2",
        "-preset",
        "veryfast",
        "-f",
        "null",
        "-",
    ]
    with log.open("wb") as out:
        proc = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=out,
            stderr=subprocess.STDOUT,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            yield
        finally:
            running = proc.poll() is None
            if running:
                proc.communicate(input=b"q", timeout=12)
    assert running, "Video workload ended before the recording"
    assert proc.returncode == 0, log
    values = dict(
        line.split("=", 1) for line in log.read_text().splitlines() if "=" in line
    )
    frames = int(values["frame"])
    assert frames >= 240, "Video load missing"
    result["encoder"] = dict(
        input="generated 1920x1080 at 60 Hz",
        codec="x264",
        threads=2,
        frames=frames,
        last_fps=float(values["fps"]),
    )


def main(root, app):
    root.mkdir(parents=True)
    library = runpy.run_path(str(Path(__file__).with_name("auto-library.py")))
    home = root / "one"
    files = library["setup"](home)
    library["write_model"](home / "Imports/master.db", library["model"](files))
    (home / "synthetic-load").touch()
    result = {
        "rerun": f"python -B Tests/pressure.py work/another-pressure {app_argument(app)}",
        "scope": "Synthetic loopback, CPU encode and offscreen WebGL. Virtual output. Physical VR and drivers untested.",
    }
    with live_encoder(root, result), local_traffic(result):
        run_desktops(root, app, ["one"], "motion", {}, timeout=75)
    print("Background load", result)
    (root / "load.json").write_text(json.dumps(result, indent=2))
    report = inspect(root, app)
    assert report.get("browser") and report.get("webgl")
    report.update(result)
    (root / "pressure.json").write_text(json.dumps(report, indent=2))


def check_load(record, expected):
    """Reject early starts, late writes and a graphics worker that timed out."""
    assert record["exe"] == expected, "Wrong app running the background load"
    a, b = record["from_ms"], record["to_ms"]
    launch, finish = record["launch_ms"], record["flushed_ms"]
    assert a <= launch < finish <= b, (
        "incomplete stress coverage",
        a,
        launch,
        finish,
        b,
    )
    assert record["webgl"]["ms"] >= b - a, "Graphics ended before the load window"
    assert record["webgl"]["draws"] >= 45 and record["encoder"]["frames"] >= 240
    assert record["loopback"]["megabits_per_second"] >= 60
    assert record["browser"]["records"] == 18539 and record["browser"]["playlists"] == 581


def under_load(path, app, run_trial, captures):
    """Use a separate, isolated mixing window with a synthetic library.

    Compare wall-clock bounds with the graphics worker trace. A successful
    mix after the workload ended is not a measured stress trial.
    """
    from concurrent.futures import ThreadPoolExecutor

    background = path / "load"
    with ThreadPoolExecutor(max_workers=1) as worker:
        session = worker.submit(main, background, app)
        limit = time.monotonic() + 40
        while not list((background / "one/Takes").glob("*/master.wav")):
            if session.done():
                session.result()
                raise RuntimeError("Graphics trial did not start a recording")
            if time.monotonic() > limit:
                raise TimeoutError("Waiting for the background trial")
            time.sleep(0.08)
        time.sleep(2)
        launch = time.time_ns() / 1e6
        reports = run_trial()
        session.result()
    load = read(background / "pressure.json")
    trace = read(background / "one/motion-one.json")
    a = trace["phases"]["steady"][0]
    b = trace["phases"]["sustain"][1]
    # Device taps and recorder files are finalized before the windows
    # exit. Use the last write, including the final header update.
    finish = max(file.stat().st_mtime_ns / 1e6 for file in captures(reports))
    record = dict(
        exe=load["exe"],
        from_ms=a,
        to_ms=b,
        launch_ms=launch,
        flushed_ms=finish,
        **{k: load[k] for k in ("webgl", "loopback", "encoder", "render", "browser")},
    )
    (path / "load.json").write_text(json.dumps(record, indent=2) + "\n")
    return reports


if __name__ == "__main__":
    main(
        Path(sys.argv[1]).resolve(),
        Path(sys.argv[2] if len(sys.argv) > 2 else APP_PATH).resolve(
            strict=True
        ),
    )
