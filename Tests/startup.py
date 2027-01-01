"""Time a start of Selecta with a large made-up library.

python Tests/startup.py <selecta-desktop.exe> <new folder> [--runs N]
    [--tracks N] [--json file] [--compare file] [--frames] [--case cold|...]

Everything happens in the new folder: a portable copy with its own library,
settings, browser data and window lock, marked as isolated. It cannot find an
installed Selecta. The windows open on a desktop of their own, never in front
of other work. Results are milliseconds, median and worst of all runs.
"""
import argparse
import asyncio
import ctypes as C
from ctypes import wintypes as W
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import sys
import threading
import time
import urllib.request
import uuid

import psutil

k32 = C.WinDLL("kernel32", use_last_error=True)
u32 = C.WinDLL("user32", use_last_error=True)
u32.SetProcessDPIAware()
u32.CreateDesktopW.restype = W.HANDLE
u32.CreateDesktopW.argtypes = [
    W.LPCWSTR, W.LPCWSTR, C.c_void_p, W.DWORD, W.DWORD, C.c_void_p]
u32.SetThreadDesktop.argtypes = [W.HANDLE]
u32.PostMessageW.argtypes = [W.HWND, W.UINT, W.WPARAM, W.LPARAM]
VISIT = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)


class Startup(C.Structure):
    _fields_ = [
        ("cb", W.DWORD), ("reserved", W.LPWSTR), ("desktop", W.LPWSTR),
        ("title", W.LPWSTR), ("x", W.DWORD), ("y", W.DWORD), ("w", W.DWORD),
        ("h", W.DWORD), ("cx", W.DWORD), ("cy", W.DWORD), ("fill", W.DWORD),
        ("flags", W.DWORD), ("show", W.WORD), ("size2", W.WORD),
        ("reserved2", C.c_void_p), ("i", W.HANDLE), ("o", W.HANDLE),
        ("e", W.HANDLE)]


class Process(C.Structure):
    _fields_ = [("process", W.HANDLE), ("thread", W.HANDLE),
                ("pid", W.DWORD), ("tid", W.DWORD)]


# --- A library the size of a working DJ's -----------------------------------

WORDS = "Amber Basin Cedar Delta Ember Fjord Grove Harbor Inlet Juniper Kelp Lagoon Meadow Nimbus Orchid Prairie Quartz Ridge Summit Tundra Umber Valley Willow Zephyr".split()
KEYS = [f"{n}{x}" for n in range(1, 13) for x in "AB"]


def name(n, count):
    out = []
    for _ in range(count):
        out.append(WORDS[n % len(WORDS)])
        n = n * 31 + 7
    return " ".join(out)


def tone(period):
    """Five minutes of 48 kHz mono."""
    wave = b"".join(((i % period - period // 2) * 60).to_bytes(2, "little", signed=True)
                    for i in range(period * 480))
    sound = (wave * (48000 * 300 // len(wave) * 2 + 2))[:48000 * 300 * 2]
    return (b"RIFF" + (36 + len(sound)).to_bytes(4, "little") + b"WAVEfmt "
            + b"".join(v.to_bytes(n, "little") for v, n in
                       [(16, 4), (1, 2), (1, 2), (48000, 4), (96000, 4), (2, 2), (16, 2)])
            + b"data" + len(sound).to_bytes(4, "little") + sound)


def library(data, tracks):
    music = data.parent / "Music"
    music.mkdir()
    database = data / "Imports" / "master.db"
    entries, items, ids, exported, known = [], {}, {}, {}, {}
    for n in range(tracks):
        file = music / f"{n:05} {name(n, 3)}.wav"
        # The first two can be played. The rest are only rows.
        sound = n < 2 and tone(180 + 40 * n)
        file.write_bytes(sound or b"RIFF" + n.to_bytes(4, "little") + b"WAVE" + bytes(200))
        info = file.stat()
        track = hashlib.sha256(sound or str(n).encode()).hexdigest()
        title, artist = f"{name(n, 3)} {n}", name(n // 7, 2)
        bpm, key = 120 + n % 60, KEYS[n % 24]
        meta = {
            "Album": name(n // 11, 3), "Genre": WORDS[n % 9], "Size": str(info.st_size),
            "Duration": str(200 + n % 240), "Year": str(2000 + n % 26),
            "Loudness": f"{-7 - n % 50 / 10}", "GridAnalysis": "uncertain-v3",
            "KeyAnalysis": "done", "Label": name(n // 13, 2), "Comments": name(n, 8),
            "Added": f"2024-{n % 12 + 1:02}-{n % 28 + 1:02}",
        }
        frame = 48000 * 60 / bpm
        entries.append({
            "id": track, "path": str(file), "title": title, "artist": artist, "key": key,
            "marks": {"bpm": bpm, "grid": 480.0, "cue": 480.0, "drop": frame * 64 + 480},
            "tagged": True, "has_grid": True, "meta": meta})
        known[track] = hashlib.sha256(track.encode()).hexdigest()
        row = {
            "fields": {
                "Location": str(file), "Name": title, "Artist": artist, "Album": meta["Album"],
                "AverageBpm": f"{bpm}.00", "Tonality": key, "Genre": meta["Genre"],
                "TotalTime": meta["Duration"], "Year": meta["Year"], "Label": meta["Label"],
                "Comments": meta["Comments"], "DateAdded": meta["Added"], "TrackID": str(n)},
            "tempos": [{"Inizio": "0.010", "Bpm": f"{bpm}.00", "Metro": "4/4", "Battito": "1"}],
            "cues": [{
                "key": f"rb-cue-{n}-{c}", "name": name(n + c, 1), "at": int(frame * 32 * c),
                "end": None, "slot": c if c < 8 else None, "kind": "cue"} for c in range(n % 6)],
            "markers": [], "issue": ""}
        exported[f"rb:{n}"] = row
        items[track] = row
        ids[f"rb:{n}"] = {"id": track, "stamp": f"{info.st_size}-{info.st_mtime_ns // 100 * 100}"}
    lists, own = [], []
    for n in range(300):
        rows = [f"rb:{(n * 37 + i * 13) % tracks}" for i in range(20 + n % 90)]
        lists.append({"key": f"rk-list-{n}", "name": f"{name(n, 2)} {n}",
                      "folder": [WORDS[n % 24]], "ids": rows})
    for n in range(33):
        own.append({"key": f"mine-{n}", "name": f"Set {n + 1}", "folder": [],
                    "ids": [entries[(n * 41 + i * 7) % tracks]["id"] for i in range(40)]})
    stamp = "bench"
    catalog = {
        "linked": {"native": True, "file": str(database), "stamp": stamp, "items": items,
                   "lists": [{**x, "ids": [ids[i]["id"] for i in x["ids"]]} for x in lists],
                   "missing": 0, "skipped_refs": 0},
        "native_ids": ids, "linked_only": [e["id"] for e in entries], "playlists": own}
    write(data / "collection.json", {"entries": entries, "catalog": catalog, "favorites": {}})
    shutil.copyfile(data / "collection.json", data / "collection.good.json")
    index = {"schema": 1, "items": exported, "lists": lists, "outline": [], "folders": 24,
             "skipped_refs": 0}
    (data / "Rekordbox.index").write_bytes(
        stamp.encode() + json.dumps(index, separators=(",", ":")).encode())
    write(data / "Sounds.json", {"known": known, "volumes": {k: 1 for k in known},
                                 "arrived": {k: i for i, k in enumerate(known)}})


def write(path, value):
    path.write_text(json.dumps(value, separators=(",", ":")), encoding="utf8")


# --- One portable copy ------------------------------------------------------

class Copy:
    def __init__(self, exe, folder, tracks):
        self.top = folder / "Selecta"
        self.data = self.top / "Data"
        self.data.mkdir(parents=True)
        # Without this marker nothing here may run.
        (self.data / ".isolated").write_bytes(b"")
        write(self.data / "decks.json", {"keep_in_tray": True, "tray_ask": False,
                                         "confirm_close": False})
        self.exe = self.top / "Selecta.exe"
        shutil.copyfile(exe, self.exe)
        for helper in ["selecta-clock.exe", "selecta-tool.exe"]:
            if (exe.parent / helper).is_file():
                shutil.copyfile(exe.parent / helper, self.top / helper)
        library(self.data, tracks)
        self.name = "selecta-" + uuid.uuid4().hex[:12]
        self.desktop = u32.CreateDesktopW(self.name, None, None, 0, 0x10000000, None)
        if not self.desktop or not u32.SetThreadDesktop(self.desktop):
            raise C.WinError(C.get_last_error())

    def start(self, *args):
        assert (self.data / ".isolated").is_file()
        home = self.top.parent / "Home"
        home.mkdir(exist_ok=True)
        env = dict(os.environ, SELECTA_SILENT="1", LOCALAPPDATA=str(home), APPDATA=str(home),
                   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=0 --mute-audio --disable-gpu")
        block = C.create_unicode_buffer(
            "".join(f"{k}={v}\0" for k, v in sorted(env.items(), key=lambda x: x[0].upper())) + "\0")
        line = C.create_unicode_buffer(subprocess.list2cmdline([str(self.exe), *args]))
        info, made = Startup(), Process()
        info.cb, info.desktop = C.sizeof(info), self.name
        started = time.time()
        if not k32.CreateProcessW(str(self.exe), line, None, None, False, 0x400, block,
                                  str(self.top), C.byref(info), C.byref(made)):
            raise C.WinError(C.get_last_error())
        k32.CloseHandle(W.HANDLE(made.process))
        k32.CloseHandle(W.HANDLE(made.thread))
        return made.pid, started

    def running(self):
        here = str(self.top).lower()
        found = []
        for p in psutil.process_iter(["exe", "name"]):
            if (p.info["exe"] or "").lower().startswith(here):
                found.append(p)
        return found

    def windows(self):
        """Every titled window on this desktop: handle, process, title, shown."""
        found = []

        @VISIT
        def visit(h, _):
            pid = W.DWORD()
            u32.GetWindowThreadProcessId(W.HWND(h), C.byref(pid))
            title = C.create_unicode_buffer(200)
            u32.GetWindowTextW(W.HWND(h), title, 200)
            if title.value:
                found.append((h, pid.value, title.value, bool(u32.IsWindowVisible(W.HWND(h)))))
            return True

        u32.EnumDesktopWindows(W.HANDLE(self.desktop), visit, 0)
        return found

    def main(self):
        return next((w for w in self.windows() if re.match(r"Selecta \d", w[2])), None)

    def log(self):
        try:
            return (self.data / "Logs/selecta.log").read_text(encoding="utf8").splitlines()
        except OSError:
            return []

    def kill(self):
        """End only the app, as a crash does. Its browser leaves by itself."""
        family = [q for p in self.running() for q in [p, *p.children(recursive=True)]]
        for p in self.running():
            p.kill()
        _, left = psutil.wait_procs(family, 10)
        for p in left:
            p.kill()

    def close(self):
        """What the X button sends."""
        u32.PostMessageW(W.HWND(self.main()[0]), 0x0010, 0, 0)


def until(test, seconds=60):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        value = test()
        if value:
            return value
        time.sleep(0.01)
    raise TimeoutError


def steps(line):
    return {k: float(v) for k, v in re.findall(r"(\w+) (\d+)", line.split("startup:", 1)[1])}


def startups(copy):
    return [x for x in copy.log() if x.split(" ")[2:3] == ["startup:"]]


def timed(copy, before):
    line = until(lambda: next(iter(startups(copy)[before:]), None), 90)
    return steps(line)


async def script(copy, code):
    import websockets
    port = int(next((copy.data / "WebView").rglob("DevToolsActivePort")).read_text().splitlines()[0])
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as r:
        page = next(p for p in json.load(r) if "tauri.localhost" in p["url"])
    async with websockets.connect(page["webSocketDebuggerUrl"], max_size=None) as socket:
        await socket.send(json.dumps({"id": 1, "method": "Runtime.evaluate", "params": {
            "expression": code, "awaitPromise": True, "returnByValue": True}}))
        while True:
            reply = json.loads(await socket.recv())
            if reply.get("id") == 1:
                return reply["result"]["result"].get("value")


def ask(copy, code):
    return asyncio.run(script(copy, code))


# --- What is timed ----------------------------------------------------------

gdi = C.WinDLL("gdi32")
for lib, call, back, args in [
        (u32, "GetDC", W.HDC, [W.HWND]), (u32, "ReleaseDC", C.c_int, [W.HWND, W.HDC]),
        (u32, "PrintWindow", W.BOOL, [W.HWND, W.HDC, W.UINT]),
        (gdi, "CreateCompatibleDC", W.HDC, [W.HDC]),
        (gdi, "CreateCompatibleBitmap", W.HANDLE, [W.HDC, C.c_int, C.c_int]),
        (gdi, "SelectObject", W.HANDLE, [W.HDC, W.HANDLE]),
        (gdi, "DeleteObject", W.BOOL, [W.HANDLE]), (gdi, "DeleteDC", W.BOOL, [W.HDC]),
        (gdi, "GetDIBits", C.c_int, [
            W.HDC, W.HANDLE, W.UINT, W.UINT, C.c_void_p, C.c_void_p, W.UINT])]:
    getattr(lib, call).restype, getattr(lib, call).argtypes = back, args


def picture(handle):
    """The window as Windows draws it, also behind other windows."""
    from PIL import Image
    area = W.RECT()
    u32.GetClientRect(W.HWND(handle), C.byref(area))
    w, h = area.right, area.bottom
    if not w or not h:
        return None
    screen = u32.GetDC(handle)
    memory = gdi.CreateCompatibleDC(screen)
    bitmap = gdi.CreateCompatibleBitmap(screen, w, h)
    prior = gdi.SelectObject(memory, bitmap)
    data = C.create_string_buffer(w * h * 4)
    head = (C.c_uint32 * 10)(40, w, 2**32 - h, 1 | 32 << 16)
    u32.PrintWindow(handle, memory, 3)
    gdi.SelectObject(memory, prior)
    gdi.GetDIBits(memory, bitmap, 0, h, data, head, 0)
    gdi.DeleteObject(bitmap)
    gdi.DeleteDC(memory)
    u32.ReleaseDC(handle, screen)
    return Image.frombuffer("RGB", (w, h), data, "raw", "BGRX", 0, 1)


def film(copy, started, folder, seconds, every=0.1):
    """Save the window every 100 ms, named after the time since `started`."""
    folder.mkdir(parents=True)
    end = started + seconds
    turn = started
    while time.time() < end:
        turn += every
        if (pause := turn - time.time()) > 0:
            time.sleep(pause)
        if found := copy.main():
            at = round((time.time() - started) * 1000)
            if found[3] and (shot := picture(found[0])):
                shot.save(folder / f"{at:05}.png", compress_level=1)


def cold(copy):
    """From Windows creating the process, with nothing running."""
    before = len(startups(copy))
    copy.start()
    result = timed(copy, before)
    copy.kill()
    return result


def tray(copy):
    """Open from the tray icon's state: closed to the tray, launched again."""
    if not copy.main():
        before = len(startups(copy))
        copy.start()
        timed(copy, before)
        time.sleep(2)
    copy.close()
    until(lambda: any("in the tray" in x for x in copy.log()[-3:]) and not copy.main())
    time.sleep(3)
    before = len(startups(copy))
    copy.start()
    return timed(copy, before)


def opened(copy):
    if not copy.main():
        before = len(startups(copy))
        copy.start()
        timed(copy, before)
        time.sleep(1)
    return W.HWND(copy.main()[0])


def again(copy):
    """Launched a second time with the window minimized."""
    window = opened(copy)
    u32.ShowWindow(window, 6)
    until(lambda: u32.IsIconic(window))
    began = time.perf_counter()
    copy.start()
    until(lambda: not u32.IsIconic(window), 20)
    result = {"window": (time.perf_counter() - began) * 1000}
    until(lambda: len([p for p in copy.running() if p.info["name"] == "Selecta.exe"]) == 1, 20)
    return {**result, "left": (time.perf_counter() - began) * 1000}


DECKS = """(async()=>{
  const ask=(cmd,a={})=>window.__TAURI_INTERNALS__.invoke("request",{req:{cmd,...a}});
  return JSON.stringify((await ask("snapshot")).view.board.decks.slice(0,2).map(
    d=>({id:d.id,ready:d.length>0,playing:d.playing,pos:d.pos,pitch:d.pitch,fader:d.fader,low:d.low})))})()"""
LOAD = """(async()=>{
  const ask=(cmd,a={})=>window.__TAURI_INTERNALS__.invoke("request",{req:{cmd,...a}});
  const decks=async()=>(await ask("snapshot")).view.board.decks;
  const songs=(await ask("library")).songs.filter(s=>/^[^ ]+ [^ ]+ [^ ]+ [01]$/.test(s.title));
  if(!(await decks())[0].length)for(const [side,s] of songs.entries())
    await ask("control",{change:{side,op:"select",id:s.id,rev:0,value:0,marks:s.marks}});
  while(!(await decks()).slice(0,2).every(d=>d.length))await new Promise(r=>setTimeout(r,50));
  const to=async(side,op,value)=>{const {id,rev}=(await decks())[side];
    await ask("control",{change:{side,op,value,id,rev}})};
  for(const [side,op,value] of [[0,"seek",4800000],[0,"pitch",1.5],[0,"fader",0.8],[1,"seek",960000],
    [1,"low",0.3],[1,"fader",0],[0,"play",0]])await to(side,op,value);
})()"""


def crash(copy):
    """Ended while a deck plays, then started again. Everything comes back."""
    window = opened(copy)
    ask(copy, LOAD)
    u32.SetWindowPos(window, None, 90, 70, 1500, 880, 0x14)
    time.sleep(4)
    decks, box = json.loads(ask(copy, DECKS)), rect(window)
    assert decks[0]["playing"]
    copy.kill()
    before, lines = len(startups(copy)), len(copy.log())
    _, started = copy.start()
    until(lambda: any(" back after " in x for x in copy.log()[lines:]), 60)
    back = (time.time() - started) * 1000
    result = timed(copy, before)
    now = json.loads(ask(copy, DECKS))
    for was, is_now in zip(decks, now):
        assert is_now["ready"] and not is_now["playing"], now
        assert all(is_now[k] == was[k] for k in ["id", "pitch", "fader", "low"]), (was, is_now)
        assert -48000 * 3 < is_now["pos"] - was["pos"] <= 48000, (was, is_now)
    assert rect(W.HWND(copy.main()[0])) == box, (box, rect(W.HWND(copy.main()[0])))
    return {**result, "back": back}


def rect(window):
    box = W.RECT()
    u32.GetWindowRect(window, C.byref(box))
    return box.left, box.top, box.right, box.bottom


CASES = {"cold": cold, "tray": tray, "again": again, "crash": crash}


def median(rows):
    return {k: [round(statistics.median(r[k] for r in rows)), round(max(r[k] for r in rows))]
            for k in rows[0]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--case", choices=CASES, action="append")
    parser.add_argument("--runs", type=int, default=5)
    parser.add_argument("--tracks", type=int, default=10000)
    parser.add_argument("--json", type=Path)
    parser.add_argument("--compare", type=Path)
    parser.add_argument("--frames", action="store_true", help="save the window every 100 ms")
    options = parser.parse_args()
    options.folder.mkdir(parents=True)
    copy = Copy(options.exe.resolve(), options.folder.resolve(), options.tracks)
    results = {}
    try:
        # A first run finishes the setup and fills Windows' own file cache.
        before = len(startups(copy))
        copy.start()
        timed(copy, before)
        ask(copy, "localStorage.setItem('selecta-setup-v1','done');"
            "localStorage.setItem('selecta.feature.vault-sync-v1','done')")
        time.sleep(2)
        copy.kill()
        if options.frames:
            _, started = copy.start()
            film(copy, started, options.folder / "frames", 6)
            copy.kill()
            return
        for case in options.case or CASES:
            rows = []
            for _ in range(options.runs):
                rows.append(CASES[case](copy))
                print(case, rows[-1], flush=True)
                time.sleep(1)
            results[case] = median(rows)
            copy.kill()
            (copy.data / "last-decks.json").unlink(missing_ok=True)
    finally:
        copy.kill()
    old = json.loads(options.compare.read_text()) if options.compare else {}
    for case, row in results.items():
        print(case)
        for step, (middle, worst) in row.items():
            was = old.get(case, {}).get(step)
            print(f"  {step:12} {middle:6} worst {worst:6}" + (f"   was {was[0]:6}" if was else ""))
    if options.json:
        options.json.write_text(json.dumps(results, indent=1))


if __name__ == "__main__":
    main()
