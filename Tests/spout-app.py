"""Selecta itself, from the first click to a picture in another program, with a
made-up OBS on this computer's network. It never looks for the real one.

Draws on the graphics card. Build as for Tests/spout-output.py, and also the
app: cargo build -p selecta-desktop. Then:

  python Tests/spout-app.py <selecta-desktop.exe> <spout folder> [png folder]

It needs FFmpeg for its made-up camera and never opens a real one.

SELECTA_GPU_TURN names a folder that jobs on this computer take in turns.
"""

import asyncio
import base64
import ctypes
import importlib.util
import json
import logging
import os
import shutil
import struct
import subprocess
import sys
import time
import urllib.request
import zlib
from pathlib import Path
import websockets

# It says when a connection ends, which is part of the evening.
logging.getLogger("websockets").setLevel(logging.CRITICAL)
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("spout", HERE / "spout-output.py")
spout = importlib.util.module_from_spec(spec)
spec.loader.exec_module(spout)


def png():
    def part(kind, data):
        whole = kind + data
        return (
            struct.pack(">I", len(data)) + whole + struct.pack(">I", zlib.crc32(whole))
        )

    return (
        b"\x89PNG\r\n\x1a\n"
        + part(b"IHDR", struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0))
        + part(b"IDAT", zlib.compress(b"\0\x20\x40\x60\xff"))
        + part(b"IEND", b"")
    )


class Obs:
    """What Selecta may ask of OBS, for sources that can be added and moved."""

    def __init__(self):
        self.inputs, self.scenes, self.settings, self.asked = [], {}, {}, []
        self.plugin, self.sockets = False, set()

    def items(self, scene):
        return [dict(i, sceneItemIndex=n) for n, i in enumerate(self.scenes[scene])]

    def on(self):
        names = {i["inputUuid"]: i["inputName"] for i in self.inputs}
        return [
            names[i["sourceUuid"]]
            for items in self.scenes.values()
            for i in items
            if i["sceneItemEnabled"]
        ]

    def put(self, scene, source, on):
        number = sum(map(len, self.scenes.values())) + 1
        self.scenes[scene].append(
            dict(
                sceneItemId=number,
                sourceUuid=source,
                sceneItemEnabled=on,
                isGroup=False,
                sceneItemTransform=dict(scaleX=1, scaleY=1),
            )
        )
        return number

    def answer(self, request, d):
        self.asked.append(request)
        scene, source = d.get("sceneUuid"), d.get("sourceUuid")
        match request:
            case "GetStreamStatus" | "GetRecordStatus":
                return dict(outputActive=False)
            case "GetOutputList":
                return dict(outputs=[dict(outputActive=False)])
            case "GetSceneCollectionList":
                return dict(currentSceneCollectionName="Rehearsal")
            case "GetInputKindList":
                spout = ["spout_capture"] if self.plugin else []
                return dict(inputKinds=["browser_source", *spout])
            case "GetInputList":
                return dict(inputs=self.inputs)
            case "GetInputSettings":
                return dict(inputSettings=self.settings[d["inputUuid"]])
            case "GetInputMute":
                return dict(inputMuted=False)
            case "GetVideoSettings":
                return dict(baseWidth=1920, baseHeight=1080)
            case "GetSceneList":
                return dict(
                    scenes=[dict(sceneUuid=s, sceneName=s) for s in self.scenes]
                )
            case "GetGroupList":
                return dict(groups=[])
            case "GetCurrentProgramScene":
                return dict(sceneUuid=next(iter(self.scenes)))
            case "GetSceneItemList":
                return dict(sceneItems=self.items(scene))
            case "GetSourceActive":
                on = any(
                    i["sourceUuid"] == source and i["sceneItemEnabled"]
                    for items in self.scenes.values()
                    for i in items
                )
                return dict(videoActive=on, videoShowing=on)
            case "GetSourceFilterList":
                return dict(filters=[])
            case "GetSourceScreenshot":
                data = base64.b64encode(png()).decode()
                return dict(imageData="data:image/png;base64," + data)
            case "CreateScene":
                self.scenes[d["sceneName"]] = []
                return dict(sceneUuid=d["sceneName"])
            case "CreateInput":
                made = f"in-{len(self.inputs)}"
                self.inputs.append(
                    dict(
                        inputUuid=made,
                        inputName=d["inputName"],
                        inputKind=d["inputKind"],
                    )
                )
                self.settings[made] = d["inputSettings"]
                return dict(inputUuid=made, sceneItemId=self.put(scene, made, True))
            case "CreateSceneItem":
                return dict(sceneItemId=self.put(scene, source, d["sceneItemEnabled"]))
            case "SetInputSettings":
                self.settings[d["inputUuid"]].update(d["inputSettings"])
                return {}
            case "SetSceneItemEnabled" | "SetSceneItemTransform" | "SetSceneItemIndex":
                items = self.scenes[scene]
                item = next(i for i in items if i["sceneItemId"] == d["sceneItemId"])
                if "sceneItemEnabled" in d:
                    item["sceneItemEnabled"] = d["sceneItemEnabled"]
                if "sceneItemIndex" in d:
                    items.remove(item)
                    items.insert(d["sceneItemIndex"], item)
                return {}
        raise AssertionError("Selecta asked OBS for " + request)

    async def asks(self, socket):
        try:
            while True:
                yield await socket.recv()
        except websockets.ConnectionClosed:
            pass

    async def reopen(self, plugin):
        """OBS was closed and opened again, now with the plugin or without."""
        self.plugin = plugin
        self.asked.clear()
        for socket in list(self.sockets):
            await socket.close()
        while "GetInputKindList" not in self.asked:
            await asyncio.sleep(0.1)

    async def serve(self, socket):
        self.sockets.add(socket)
        await socket.send(json.dumps(dict(op=0, d={})))
        await socket.recv()
        await socket.send(json.dumps(dict(op=2, d={})))
        async for text in self.asks(socket):
            d = json.loads(text)["d"]
            data = self.answer(d["requestType"], d.get("requestData") or {})
            reply = dict(
                requestId=d["requestId"],
                requestType=d["requestType"],
                requestStatus=dict(result=True, code=100),
                responseData=data,
            )
            await socket.send(json.dumps(dict(op=7, d=reply)))


class Page:
    def __init__(self, socket):
        self.socket, self.count = socket, 0

    async def call(self, method, **params):
        self.count += 1
        await self.socket.send(
            json.dumps(dict(id=self.count, method=method, params=params))
        )
        while True:
            m = json.loads(await self.socket.recv())
            if m.get("id") == self.count:
                assert "error" not in m, m
                return m["result"]

    async def run(self, code):
        r = await self.call(
            "Runtime.evaluate", expression=code, returnByValue=True, awaitPromise=True
        )
        assert "exceptionDetails" not in r, r
        return r["result"].get("value")

    async def until(self, code, seconds=40):
        end = time.time() + seconds
        while time.time() < end:
            if value := await self.run(code):
                return value
            await asyncio.sleep(0.15)
        raise AssertionError(
            "Timed out: "
            + code
            + "\n"
            + str(await self.run("document.body.innerText"))[-900:]
        )

    async def size(self, width, height, scale):
        await self.call(
            "Emulation.setDeviceMetricsOverride",
            width=width,
            height=height,
            deviceScaleFactor=scale,
            mobile=False,
        )

    async def shot(self, folder, name):
        """At 1440 pixels, and on a 4K screen at 175 %."""
        for prefix, *size in (("3840", 2194, 1234, 1.75), ("1440", 1440, 900, 1)):
            await self.size(*size)
            await asyncio.sleep(2)
            r = await self.call("Page.captureScreenshot", format="png")
            (folder / f"{prefix}-{name}.png").write_bytes(base64.b64decode(r["data"]))

    async def click(self, find):
        """The click of a person, which opening a camera needs. A lab window
        blocks real input. This lets one click through."""
        at = await self.until(
            f"(()=>{{const b={find};if(!b||b.disabled)return;b.scrollIntoView({{block:'center'}});"
            "const r=b.getBoundingClientRect();return r.width&&[r.x+r.width/2,r.y+r.height/2]})()"
        )
        await self.run(
            "(()=>{const p=Event.prototype;window.held=[p.stopImmediatePropagation,p.preventDefault];"
            "p.stopImmediatePropagation=p.preventDefault=function(){}})()"
        )
        for kind in ("mousePressed", "mouseReleased"):
            await self.call(
                "Input.dispatchMouseEvent",
                type=kind,
                x=at[0],
                y=at[1],
                button="left",
                clickCount=1,
            )
        await self.run(
            "[Event.prototype.stopImmediatePropagation,Event.prototype.preventDefault]=window.held;0"
        )


def press(words, where="document"):
    return (
        f"(()=>{{const b=[...{where}.querySelectorAll('button')].find(b=>"
        f"b.textContent.trim()==={json.dumps(words)}&&!b.disabled);b?.click();return !!b}})()"
    )


async def main(exe, shots):
    obs = Obs()
    root = spout.WORK / "app"
    (root / "Input").mkdir(parents=True)
    camera = spout.WORK / "camera.mjpeg"
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i"]
        + ["color=0xff00ff:s=640x360:r=30:d=2", str(camera)],
        check=True,
    )
    async with websockets.serve(obs.serve, "127.0.0.1", 0) as server:
        port = server.sockets[0].getsockname()[1]
        (root / "obs-websocket.json").write_text(
            json.dumps(dict(server_enabled=True, server_port=port, server_password=""))
        )
        app = subprocess.Popen(
            [exe, "--lab", root, "look"],
            env=dict(
                os.environ,
                WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=0 --mute-audio"
                " --use-fake-device-for-media-stream"
                f" --use-file-for-fake-video-capture={camera}",
            ),
        )
        try:
            await follow(obs, root, app, shots)
        except Exception:
            print("Selecta:", app.poll(), "OBS was asked for", obs.asked[-25:])
            log = max(root.rglob("*.log"), default=None, key=os.path.getmtime)
            print(log and log.read_text(errors="replace")[-1500:])
            raise
        finally:
            spout.kill(app.pid)


def draws(p):
    """Whether this process belongs to the page that is sent."""
    try:
        return "WebView-output" in " ".join(p.cmdline())
    except spout.psutil.Error:
        return False


async def cost(app, what):
    """What Selecta and its browsers take. OBS drawing the page comes on top."""

    def spent():
        total = {}
        for p in spout.family(app.pid):
            try:
                t = p.cpu_times()
                part = "own"
                if "webview2" in p.name().lower():
                    part = "page sent" if draws(p) else "window"
                size = p.memory_info().private / 2**20
                total[p.pid] = (t.user + t.system, size, part)
            except spout.psutil.Error:
                pass
        return total

    await asyncio.sleep(3)
    before, began = spent(), time.time()
    await asyncio.sleep(8)
    after, took = spent(), time.time() - began
    for part in ("own", "window", "page sent"):
        pids = {p for p in after if after[p][2] == part and p in before}
        if pids:
            cores = sum(after[p][0] - before[p][0] for p in pids) / took
            print(
                f"    {what}, {part}: {cores:.2f} processor threads,",
                f"{sum(after[p][1] for p in pids):.0f} MB of memory,",
                f"{spout.memory(pids)} MB of graphics memory",
            )


async def follow(obs, root, app, shots):
    target = None
    for _ in range(300):
        await asyncio.sleep(0.2)
        assert app.poll() is None, "Selecta closed"
        try:
            found = next((root / "WebView").rglob("DevToolsActivePort"))
            port = found.read_text().split()[0]
            list_ = json.load(
                urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list")
            )
            target = next(t for t in list_ if "tauri.localhost" in t["url"])
            break
        except (StopIteration, OSError):
            pass
    assert target, "No window"
    async with websockets.connect(
        target["webSocketDebuggerUrl"], max_size=None, ping_interval=None
    ) as socket:
        page = Page(socket)
        await page.call("Page.enable")
        await page.size(1440, 900, 1)
        # The blank page before it has no storage.
        await page.until(
            "(()=>{try{return !!localStorage&&document.readyState==='complete'}catch{return false}})()"
        )
        await page.run(
            "localStorage.setItem('selecta-setup-v1','done');localStorage.setItem('selecta-monitor-venue','orbit');location.reload()"
        )
        await asyncio.sleep(1)
        await evening(obs, app, page, shots)


VISUALS = """document.querySelector('[data-id="visuals"]')"""
PANEL = "document.querySelector('[data-id=obs-connect]')"
LIVE = "(document.querySelector('.sentPicture')?.dataset.shown==='true')"
PAGE, SPOUT = "Selecta Stage - Orbit", "Selecta Spout - Orbit"


def agent(name):
    return f"document.querySelector(\"[data-agent='visuals.{name}']\")"


def tap(name):
    return f"(()=>{{const b={agent(name)};if(!b||b.disabled)return false;b.click();return true}})()"


def way(words):
    return f"{PANEL}?.querySelector('[data-id=output-kind] [aria-pressed=true]')?.textContent==={json.dumps(words)}"


def on_screen(name):
    return (
        f"{agent('show-' + name)}.closest('.vjTile').textContent.includes('On screen')"
    )


async def picture(name="Selecta Orbit", seconds=3):
    """What another program gets: the pictures, and the last one as BGRA."""
    r = await asyncio.to_thread(spout.Receiver, name, seconds, True)
    rows = [x for x in await asyncio.to_thread(r.rows) if x[1] == "p"]
    data = r.dump.read_bytes() if r.dump.exists() else b""
    return rows, data


async def sent(page, venue="orbit"):
    """How many pictures of a venue went out."""
    ask = "{req:{cmd:'obs_control',action:'watch'}}"
    return await page.run(
        f"window.__TAURI_INTERNALS__.invoke('request',{ask}).then(v=>"
        f"v.output.senders.find(s=>s.venue==='{venue}')?.frames??0)"
    )


def face(data):
    """How many pixels have the made-up camera's colour."""
    every = data[::4], data[1::4], data[2::4]
    return sum(b > 200 and g < 60 and r > 200 for b, g, r in zip(*every))


def preview_views(app):
    """Count Orbit-sized mappings in our own x64 test app, without reading memory."""
    query = ctypes.WinDLL("kernel32").VirtualQueryEx
    ptr, size = ctypes.c_void_p, ctypes.c_size_t
    query.argtypes = [ptr, ptr, ptr, size]
    query.restype = size
    info = struct.Struct("<QQIIQIIII")  # MEMORY_BASIC_INFORMATION64
    result = ctypes.create_string_buffer(info.size)
    address, views = 0, 0
    expected = (16 + 2 * 960 * 540 * 4 + 4095) & ~4095
    while query(int(app._handle), address, result, info.size) == info.size:
        base, _, _, _, length, state, _, kind, _ = info.unpack(result.raw)
        assert base + length > address
        address = base + length
        # MEM_COMMIT and MEM_MAPPED
        if state == 0x1000 and kind == 0x40000 and length == expected:
            views += 1
    assert address and app.poll() is None
    return views


async def replace_preview(app, page):
    """A reloaded window asks again for the same preview. Keep just one."""
    before = preview_views(app)
    assert before, "Orbit is on screen but has no mapped preview"
    await page.run(
        """(async () => {
          const web = window.chrome.webview;
          for (let i = 0; i < 12; i++) {
            const received = new Promise(done => {
              function onBuffer(e) {
                if (e.additionalData !== "orbit") return;
                web.removeEventListener("sharedbufferreceived", onBuffer);
                done();
              }
              web.addEventListener("sharedbufferreceived", onBuffer);
            });
            await window.__TAURI_INTERNALS__.invoke("stage_shown",
              {venue:"orbit", rate:30, first:true});
            await received;
          }
        })()"""
    )
    await page.until(LIVE)
    after = preview_views(app)
    spout.check("replacing a preview releases the old mappings", after <= before + 1,
                before=before, after=after)


async def evening(obs, app, page, shots):
    # A first start with an OBS that lacks the plugin.
    await page.until(f"!!{VISUALS}")
    await page.run(VISUALS + ".click()")
    await page.until(tap("show-lens"))
    await page.until(tap("obs"))
    await page.until(f"{PANEL}?.textContent.includes('OBS has no Spout plugin')")
    await page.until(f"{PANEL}.textContent.includes('Not in OBS yet')")
    spout.check(
        "without the plugin it is the web page", await page.run(way("Web page"))
    )
    await page.shot(shots, "1-no-plugin")
    await page.until(press("Add to OBS", PANEL))
    await page.until(f"{PANEL}.textContent.includes('In scene')")
    spout.check("the web page is in OBS", PAGE in obs.on(), on=obs.on())
    # The plugin comes, and OBS starts again. What is there stays.
    await obs.reopen(plugin=True)
    await page.until(f"!{PANEL}?.textContent.includes('OBS has no Spout plugin')")
    spout.check(
        "with the plugin the web page stays until the DJ presses Spout",
        await page.run(way("Web page")) and obs.on().count(PAGE) == 1,
    )
    await page.until(press("Spout", PANEL))
    await page.until(f"{PANEL}.textContent.includes('Selecta Orbit · Sending')")
    await page.until(VISUALS + ".dataset.state==='in-obs'")
    await page.until(LIVE)
    await asyncio.wait_for(replace_preview(app, page), timeout=20)
    spout.check(
        "Spout takes its place",
        SPOUT in obs.on() and PAGE not in obs.on(),
        on=obs.on(),
    )
    await page.shot(shots, "2-spout")
    rows, first = await picture()
    spout.check("another program gets it", bool(rows))
    await cost(app, "Spout, with Program")

    # The Director, from the tiles.
    await page.until(on_screen("lens"))
    await page.until(tap("every-off"))
    await page.until(tap("show-ink"))
    await page.until(on_screen("ink"), 15)
    await asyncio.sleep(1)
    _, other = await picture()
    spout.check("a tile changes what goes out", first != other)
    spout.check(
        "and leaves nothing to take",
        await page.run("!document.querySelector('.vjTake')"),
    )
    await page.until(tap("next"))
    await page.until(f"!{on_screen('ink')}", 15)
    await page.until(tap("every-8"))

    # Full frame and back. Orbit stays in OBS all the while.
    await page.until(press("Full frame"))
    await page.until(f"!{LIVE}")
    await page.until(tap("show-liquid"))
    before = await sent(page)
    await asyncio.sleep(3)
    after = await sent(page)
    spout.check("Orbit goes on while Full frame is open", after - before > 60)
    await page.until(press("Add to OBS", PANEL))
    await page.until(f"{PANEL}.textContent.includes('Selecta · Sending')")
    await page.until(LIVE)
    rows, _ = await picture("Selecta")
    spout.check("Full frame goes out too", bool(rows), on=obs.on())
    await page.shot(shots, "5-full-frame")
    # The webcam is private until the DJ's own Take.
    await page.until(tap("obs"))
    await page.until(tap("layout"))
    await page.click(
        "[...document.querySelectorAll('.layerTools button')].find(b=>b.textContent.trim()==='Webcam')"
    )
    await page.until(
        "document.querySelector('.cameraFields [role=status]')?.textContent==='Camera on'"
    )
    await asyncio.sleep(2)
    _, before = await picture("Selecta")
    await page.shot(shots, "3-webcam-private")
    await page.click("document.querySelector('.vlWork .vjTake')")
    await page.until("document.body.innerText.includes('Camera live')")
    await page.until(tap("switch"))
    await asyncio.sleep(2)
    _, after = await picture("Selecta")
    spout.check(
        "the webcam goes out with Take and not before",
        face(before) == 0 and face(after) > 5000,
        before=face(before),
        after=face(after),
    )
    await page.shot(shots, "4-webcam-live")
    await page.until(
        "(()=>{const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Turn off'));b?.click();return !!b})()"
    )
    await asyncio.sleep(2)
    _, off = await picture("Selecta")
    spout.check("off is off", face(off) == 0, left=face(off))

    await page.until(tap("obs"))
    await page.until(press("Orbit"))
    await page.until(LIVE)
    size = await page.run("document.querySelector('.sentPicture').width")
    spout.check("and back to Orbit", size == 960, wide=size)

    # The picture is lost: first for a moment, then for good.
    for p in [p for p in spout.family(app.pid) if draws(p)]:
        if "--type=gpu-process" in p.cmdline():
            p.kill()
    gap, last, came = 0, await sent(page), time.time()
    began = came
    while time.time() < began + 8:
        if (now := await sent(page)) != last:
            gap, last, came = max(gap, time.time() - came), now, time.time()
        await asyncio.sleep(0.05)
    gap = max(gap, time.time() - came)
    spout.check("a dead graphics process is soon forgotten", gap < 5, gap=round(gap, 1))
    stop, shot = time.time() + 60, False
    while time.time() < stop and PAGE not in obs.on():
        for p in [p for p in spout.family(app.pid) if draws(p)]:
            try:
                p.kill()
            except spout.psutil.Error:
                pass
        if not shot and await page.run(f"{PANEL}.textContent.includes('Not sending')"):
            if await page.run(VISUALS + ".dataset.state==='not-showing'"):
                shot = True
                r = await page.call("Page.captureScreenshot", format="png")
                (shots / "1440-6-not-sending.png").write_bytes(
                    base64.b64decode(r["data"])
                )
        await asyncio.sleep(0.2)
    await page.until(f"{PANEL}.textContent.includes('The web page took over')")
    spout.check(
        "the web page takes over from a picture that stays away",
        PAGE in obs.on() and SPOUT not in obs.on() and shot,
        on=obs.on(),
    )
    await page.shot(shots, "7-web-page-took-over")
    for _ in range(40):
        left = [p for p in spout.family(app.pid) if draws(p)]
        if not left:
            break
        await asyncio.sleep(0.25)
    spout.check("and Selecta stops drawing it", not left, browsers=len(left))
    await cost(app, "Web page, with Program")
    await page.until(press("Spout", PANEL))
    await page.until(f"{PANEL}.textContent.includes('Selecta Orbit · Sending')", 60)
    await page.until(VISUALS + ".dataset.state==='in-obs'")
    await page.until(LIVE)
    names = [i["inputName"] for i in obs.inputs]
    enabled = obs.on()
    spout.check(
        "both venues return to Spout, without a second source",
        all(enabled.count(name) == 1 for name in [SPOUT, "Selecta Spout"])
        and all(name not in enabled for name in [PAGE, "Selecta Stage"])
        and len(names) == len(set(names)),
        on=enabled,
    )
    # For Resolume: sent without OBS.
    await page.run(f"{PANEL}.querySelector('[data-id=output-always]').click()")
    await page.until(f"{PANEL}.querySelector('[data-id=output-always]').checked")
    await page.shot(shots, "8-always-send")
    await page.until(press("Back to decks"))
    await page.until("!document.querySelector('.sentPicture')")
    await cost(app, "Spout, Visuals closed")


if __name__ == "__main__":
    exe, sdk, *rest = sys.argv[1:]
    shots = Path(rest[0] if rest else spout.WORK).resolve()
    shots.mkdir(parents=True, exist_ok=True)
    spout.failed = 0
    try:
        spout.build_receiver(sdk)
        if spout.TURN:
            spout.take_turn()
        try:
            if (left := spout.free_memory()) < 12288:
                raise SystemExit(f"Only {left} MB of graphics memory free")
            asyncio.run(main(Path(exe).resolve(), shots))
        finally:
            if spout.TURN:
                shutil.rmtree(spout.TURN, ignore_errors=True)
    finally:
        time.sleep(1)
        shutil.rmtree(spout.WORK, ignore_errors=True)
    raise SystemExit(spout.failed)
