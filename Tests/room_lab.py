"""Loopback-only packaged rehearsal helpers. Pictures use the owned test windows."""

import hashlib
import json
import struct
import subprocess
import time

from lab_window import picture


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def digest(data):
    return hashlib.sha256(data).hexdigest()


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
