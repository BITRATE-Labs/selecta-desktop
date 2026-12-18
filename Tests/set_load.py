"""Record Windows-wide load for an isolated rehearsal, without process or user data."""

from contextlib import contextmanager
import ctypes
import json
import sys
import threading
import time


def _totals():
    api = ctypes.windll.kernel32
    times = [ctypes.c_uint64() for _ in range(3)]
    memory = (ctypes.c_uint64 * 8)()
    memory[0] = ctypes.sizeof(memory)
    if not api.GetSystemTimes(*[ctypes.byref(x) for x in times]):
        raise ctypes.WinError()
    if not api.GlobalMemoryStatusEx(ctypes.byref(memory)):
        raise ctypes.WinError()
    return times[0].value, times[1].value + times[2].value, memory[2] // (1024 * 1024)


@contextmanager
def sample_load(root, epoch):
    if sys.platform != "win32":
        yield
        return
    stop = threading.Event()
    rows = []

    def capture():
        try:
            idle, total, _ = _totals()
            while not stop.wait(2):
                cur, end, free = _totals()
                if end > total:
                    load = max(0, min(100, 100 * (1 - (cur - idle) / (end - total))))
                    rows.append(
                        [round(time.monotonic() - epoch, 3), round(load, 1), free]
                    )
                idle, total = cur, end
        except OSError:
            # Measurement must never control the mix or mask its result.
            return

    worker = threading.Thread(target=capture, daemon=True)
    worker.start()
    try:
        yield
    finally:
        stop.set()
        worker.join(timeout=2)
        if rows:
            (root / "workload.json").write_text(
                json.dumps(
                    {
                        "columns": ["elapsed_s", "system_cpu_percent", "available_mib"],
                        "min_available_mib": min(r[2] for r in rows),
                        "mean_cpu_percent": round(
                            sum(r[1] for r in rows) / len(rows), 1
                        ),
                        "samples": rows,
                    },
                    indent=2,
                )
                + "\n",
                encoding="utf-8",
            )
