"""Isolated packaged rehearsal helpers. Network tests explicitly opt in. Pictures use the owned test windows."""

from array import array
import hashlib
import math
import wave
import json
import struct
import subprocess
import time

from lab_window import picture


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def digest(data):
    return hashlib.sha256(data).hexdigest()


# Left carries one source. Right carries the other. The two independent tones
# stay present between beat markers, so a gap or a repeated kick is detectable.
def source(home, side, *, chord=False):
    rate, frequency = ((44100, 498), (48000, 1002))[side]
    values = array("h")
    for n in range(rate // 2):
        t = n / rate
        kick = math.sin(math.pi * t / 0.050) ** 2 if t < 0.050 else 0
        signal = (0.09 + 0.60 * kick) * math.cos(math.tau * t * frequency)
        if chord:
            # Test the softer notes that a stronger neighbor can mask.
            signal = (0.11 + 0.024 * kick) * math.cos(math.tau * t * frequency)
            signal += 0.043 * (math.cos(math.tau * t * 1028) + math.cos(math.tau * t * 1056))
        v = round(32767 * signal)
        values.extend((0, v) if side else (v, 0))
    target = home / "Input/Calibrate.wav"
    target.parent.mkdir(parents=True)
    with wave.open(str(target), "wb") as f:
        f.setparams((2, 2, rate, 0, "NONE", "not compressed"))
        f.writeframes(values.tobytes() * 32)
    return digest(target.read_bytes())


def run_desktops(root, app, roles, prefix, shots, timeout=140, executable="Selecta.exe"):
    children = {}
    started = time.monotonic()
    captured = set()
    reports = {}
    try:
        for name in roles:
            reopen = name == "review" or (prefix == "libraries" and name == "restart")
            profile = root / ("one" if reopen else name)
            install = app[name] if isinstance(app, dict) else app
            child = subprocess.Popen(
                [
                    str(install / executable),
                    "--lab",
                    str(profile),
                    prefix + "-" + name,
                ],
                cwd=install,
            )
            children[name] = (profile, child)
        while len(reports) < len(roles):
            if time.monotonic() - started > timeout:
                raise TimeoutError(
                    "Unfinished room: " + str([n for n in roles if n not in reports])
                )
            for name, (profile, child) in children.items():
                if name in reports:
                    continue
                path = profile / (prefix + "-" + name + ".json")
                if path.is_file() and path.stat().st_size:
                    try:
                        report = read(path)
                    except json.JSONDecodeError:
                        continue
                    reports[name] = report
                    if not report.get("ok"):
                        print("Failure in", name, report.get("error"), flush=True)
                        raise RuntimeError("See local report " + str(path))
                    print("Completed", name, flush=True)
                elif child.poll() is not None:
                    raise RuntimeError(
                        "Application exited before " + name + " completed"
                    )
            if (
                prefix == "roles"
                and "one" in reports
                and children["one"][1].poll() == 0
            ):
                (root / "event-first-exited").touch(exist_ok=True)
            if shots:
                for event, speaker in shots.items():
                    if event not in captured and (root / ("event-" + event)).exists():
                        time.sleep(0.16)
                        shot = root / (event + ".png")
                        if picture(children[speaker][1], shot):
                            # The first WebView paint can still be the small startup
                            # logo. Keep the selector open until the decks are drawn.
                            if prefix == "roles" and event == "buffer" and shot.stat().st_size < 65000:
                                shot.unlink()
                                continue
                            captured.add(event)
                            (root / ("event-seen-" + event)).touch()
            time.sleep(0.04)
        for _, p in children.values():
            assert p.wait(timeout=12) == 0
        assert captured == set(shots), (captured, shots)
        return reports
    finally:
        for _, child in children.values():
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=10)


def pcm(path):
    with path.open("rb") as f:
        assert f.read(4) == b"RIFF"
        f.read(4)
        assert f.read(4) == b"WAVE"
        while True:
            kind = f.read(4)
            size = struct.unpack("<I", f.read(4))[0]
            if kind == b"fmt ":
                fmt = f.read(size)
                codec, channels, rate, _, _, bits = struct.unpack("<HHIIHH", fmt[:16])
                assert codec in (3, 65534) and (channels, rate, bits) == (2, 48000, 32)
            elif kind == b"data":
                audio = f.read(size)
                assert size == len(audio) and len(audio) % 8 == 0
                return audio
            else:
                f.seek(size + size % 2, 1)


def same_audio(waves):
    start = max(t for t, _ in waves.values())
    end = min(t + len(b) // 8 for t, b in waves.values())
    assert end - start > 96000
    shared = None
    for who, (base, b) in waves.items():
        a = b[(start - base) * 8 : (end - base) * 8]
        if shared is None:
            shared = a
        if shared != a:
            j = next(i for i, v in enumerate(a) if v != shared[i]) // 8
            raise AssertionError(f"Disagreement on {who}, first room frame {start + j}")
    assert any(shared)
    return {"start": start, "frames": end - start, "sha256": digest(shared)}
