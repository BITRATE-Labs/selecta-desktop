"""One update from start to finish with two real programs and a local feed.

python Tests/update-path.py <old folder> <new folder> <signing key> <new folder for the run>

docs/BUILD.md says how to build the two. Each folder holds selecta-desktop.exe,
selecta-tool.exe and selecta-clock.exe. Like Tests/startup.py this uses a
portable copy of its own, marked as isolated, on a desktop nobody sees.
"""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
from pathlib import Path
import shutil
import subprocess
import threading
import time
import zipfile

from cryptography.hazmat.primitives.serialization import load_pem_private_key

from startup import Copy, DECKS, LOAD, ask, startups, timed, u32, until, write

PORT = 48917
BOUNDARY = 1 << 16
NAMES = {"desktop": "Selecta.exe", "tool": "SelectaTool.exe", "clock": "SelectaClock.exe"}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def package(folder, key):
    """A signed release with what the updater insists on."""
    files = {name: (folder / f"selecta-{kind}.exe").read_bytes() for kind, name in NAMES.items()}
    files |= {name: b"Update test" for name in ["LICENSE", "OpenVR/LICENSE", "OpenVR/openvr_api.dll"]}
    index = "".join(f"{sha(data).upper()}  {name}\r\n" for name, data in files.items()).encode()
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED, compresslevel=1) as z:
        for name, data in {**files, "SHA256SUMS.txt": index}.items():
            z.writestr("Selecta/" + name, data)
    archive = packed.getvalue()
    build = json.loads(subprocess.check_output([folder / "selecta-tool.exe", "version"]))["build"]
    payload = json.dumps({
        "product": "net.basicbit.selecta.desktop", "target": "windows-x86_64", "release": build,
        "bytes": len(archive), "archive": sha(archive), "index": sha(index), "notes": "Update test"})
    notice = json.dumps({"payload": payload, "signature": key.sign(payload.encode()).hex()}).encode()
    return build["app"], archive, notice


class Feed(BaseHTTPRequestHandler):
    mode, speed, archive, notice = "whole", 0, b"", b""

    def do_GET(self):
        data = self.notice if self.path == "/channel.json" else self.archive
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if data is self.archive:
            if self.mode == "damaged":
                data = data[:len(data) // 2] + bytes(64) + data[len(data) // 2 + 64:]
            if self.mode in ("cut", "silent"):
                data = data[:len(data) // 2]
        try:
            for at in range(0, len(data), BOUNDARY):
                self.wfile.write(data[at:at + BOUNDARY])
                if self.speed and len(data) > BOUNDARY:
                    time.sleep(BOUNDARY / self.speed)
        except OSError:
            pass  # Selecta closed.
        if self.mode == "silent" and self.path != "/channel.json":
            time.sleep(20)
        self.close_connection = True

    def log_message(self, *_):
        pass


def serve(mode, speed=0):
    Feed.mode, Feed.speed = mode, speed


def text(copy, query):
    return ask(copy, f"document.querySelector({json.dumps(query)})?.innerText??''")


def click(copy, name):
    query = f"[data-id={name}]"
    until(lambda: ask(copy, f"(()=>{{const b=document.querySelector({json.dumps(query)});"
                            "if(!b||b.disabled)return false;b.click();return true})()"), 30)


def offer(copy):
    """The launch opens it. Otherwise the title bar does."""
    time.sleep(1)
    if not ask(copy, "!!document.querySelector('[data-id=update-now],[data-id=update-steps]')"):
        click(copy, "title-update")


def library(copy):
    return ask(copy, "window.__TAURI_INTERNALS__.invoke('request',{req:{cmd:'library'}})"
                     ".then(l=>l.songs.map(s=>s.id).sort().join())")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["old", "new", "key", "folder"]:
        parser.add_argument(name, type=Path)
    options = parser.parse_args()
    key = load_pem_private_key(options.key.read_bytes(), None)
    version, Feed.archive, Feed.notice = package(options.new.resolve(), key)
    options.folder.mkdir(parents=True)
    copy = Copy(options.old.resolve() / "selecta-desktop.exe", options.folder.resolve(), 500)
    for kind, name in NAMES.items():
        shutil.copyfile(options.old / f"selecta-{kind}.exe", copy.top / name)
    write(copy.data / "decks.json", {"keep_in_tray": False, "tray_ask": False, "confirm_close": False})
    versions = copy.top / "Versions"
    started = lambda: [x for x in copy.log() if " Selecta started" in x]
    seen = 0

    def log(part, seconds=60):
        """Wait for a new line, and go on after it."""
        nonlocal seen

        def find():
            return next((n for n, x in enumerate(copy.log()) if n >= seen and part in x), None)
        try:
            until(lambda: find() is not None, seconds)
        except TimeoutError:
            raise AssertionError(f"No {part!r} after:\n" + "\n".join(copy.log()[seen:])) from None
        seen = find() + 1
        print("  " + copy.log()[seen - 1], flush=True)

    def open_copy():
        before = len(startups(copy))
        copy.start()
        timed(copy, before)

    def nothing_staged():
        assert not (versions / "pending.json").exists()
        assert not [x for x in versions.glob("*") if len(x.name) == 64]

    server = ThreadingHTTPServer(("127.0.0.1", PORT), Feed)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        # First start: answer the setup once, without a feed.
        serve("cut")
        open_copy()
        ask(copy, "localStorage.setItem('selecta-setup-v1','done');"
            "localStorage.setItem('selecta.feature.vault-sync-v1','done')")
        time.sleep(2)
        copy.kill()

        print("The connection breaks in the automatic download")
        seen = len(copy.log())
        open_copy()
        log("downloading")
        log("updates download failed. Download failed: The connection broke off")
        nothing_staged()
        assert not list(versions.glob("check-*"))
        ask(copy, LOAD.replace(',[0,"play",0]', ""))
        time.sleep(2)
        decks, songs = json.loads(ask(copy, DECKS)), library(copy)
        assert all(d["ready"] and not d["playing"] for d in decks), decks
        assert songs.count(",") == 499

        print("Nothing comes any more, after one press")
        serve("silent")
        offer(copy)
        click(copy, "update-now")
        log("updates prepare failed. Download failed: The service did not respond")
        nothing_staged()

        print("The download is damaged")
        serve("damaged")
        click(copy, "update-again")
        log("updates prepare failed. Check failed: A file is damaged")
        until(lambda: "A file is damaged" in text(copy, "[data-id=update-steps]"))
        nothing_staged()

        print("Selecta closes in the download, then starts again")
        serve("whole", 1_500_000)
        click(copy, "update-again")
        log("downloading")
        log(" MB after 1")
        copy.close()
        until(lambda: not copy.running(), 30)
        nothing_staged()
        left = list(versions.glob("check-*"))
        print("  left behind:", [x.name for x in left])
        open_copy()
        log("Selecta started")
        assert f'"app":"{version}"' not in started()[-1]
        until(lambda: json.loads(ask(copy, DECKS))[0]["ready"], 30)

        print("Selecta is ended in the download, then starts again")
        log("downloading")
        copy.kill()
        nothing_staged()
        open_copy()
        log("Selecta started")
        assert f'"app":"{version}"' not in started()[-1]

        print("One press")
        log("downloading")
        offer(copy)
        click(copy, "update-now")
        serve("whole")
        log("installing", 120)
        log("pending true")
        until(lambda: "Restarting in" in text(copy, "[data-step=restart]"))
        pressed = time.monotonic()
        before = len(startups(copy))
        log("updates restart: opening the staged version")
        print(f"  {time.monotonic() - pressed:.1f} s after the countdown began")
        log("Selecta started")
        # The launcher passes on first. Its line names the old version.
        until(lambda: f'"app":"{version}"' in started()[-1])
        timed(copy, before)
        until(lambda: json.loads(ask(copy, DECKS))[0]["ready"], 30)
        time.sleep(3)
        assert json.loads(ask(copy, DECKS)) == decks, (json.loads(ask(copy, DECKS)), decks)
        assert library(copy) == songs
        mine = [p for p in copy.running() if p.info["name"] == "Selecta.exe"]
        assert len(mine) == 1 and mine[0].info["exe"].lower().startswith(str(versions).lower())
        assert sorted(x.name for x in versions.iterdir()) == sorted([sha(Feed.archive), "active.json"])
        assert "startup: available null" in "\n".join(copy.log()[seen:])

        print("The next start opens the new version")
        copy.close()
        until(lambda: not copy.running(), 30)
        open_copy()
        assert f'"app":"{version}"' in started()[-1]
        assert library(copy) == songs
        print("Updated to", version)
    finally:
        copy.kill()
        server.shutdown()
        u32.CloseDesktop(copy.desktop)


if __name__ == "__main__":
    main()
