"""Rehearse all four deck waves, the master meter, corner Program and live encoder.

Build with npm run build and cargo test --release -p selecta-desktop --bin
selecta-desktop --no-run. Pass that test binary, mediamtx.exe, and a new
output folder. Uses a private test profile and the loopback-only test sender.
No real audio device, stream key, room, user recording or OBS is involved.
"""
import argparse
import asyncio
import base64
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess as sp
import time
import urllib.request

import websockets

HERE = Path(__file__).resolve().parent


def helper(file):
    spec = importlib.util.spec_from_file_location(file, HERE / (file + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


cast = helper("broadcast-output")
desk = helper("spout-app")


def inputs(root):
    # Four distinct test tones with varying amplitude make scrolling visible.
    folder = root / "Input"
    folder.mkdir(parents=True)
    for i in range(4):
        expr = f"0.16*(0.18+0.82*exp(-9*mod(t,0.5)))*sin(2*PI*{112+i*123}*t)"
        sp.run([
            "ffmpeg", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i",
            f"aevalsrc={expr.replace(',', chr(92)+',')}:s=48000:d=120", "-ac", "2",
            "-c:a", "pcm_s16le", folder / f"Signal {i+1}.wav"
        ], timeout=35, check=True)


async def target(root, app):
    for _ in range(200):
        if app.poll() is not None:
            raise RuntimeError("Test app could not open, check window.log")
        try:
            endpoint = next((root / "WebView").rglob("DevToolsActivePort"))
            port = int(endpoint.read_text().splitlines()[0])
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=2) as req:
                pages = json.load(req)
            return next(p["webSocketDebuggerUrl"] for p in pages if "tauri.localhost" in p["url"])
        except (OSError, IndexError, StopIteration):
            await asyncio.sleep(0.15)
    raise RuntimeError("No WebView for this test window")


INIT = """
window.ask = (cmd, args={})=> __TAURI_INTERNALS__.invoke("request",{req:{cmd,...args}});
window.snap = async()=> (await ask("snapshot")).view.board.decks;
window.$ = q=>document.querySelector(q);
window.control = async(side,op,value=0)=>{
  const {id,rev}=(await snap())[side];
  return ask("control",{change:{id,rev,op,side,value}});
};
window.attach = async()=>{
  const tracks=(await ask("library")).songs;
  for(let side=0;side<4;side++){
    const id=tracks[side].id;
    await ask("control",{change:{side,op:"select",id,rev:1,
      marks:{bpm:120,grid:0,cue:0,drop:192000}}});
  }
};
window.counts = {preview:0, reads:0, waves:0};
const proto=CanvasRenderingContext2D.prototype, put=proto.putImageData;
proto.putImageData=function(...args){
  if(this.canvas.matches(".sentPicture"))counts.preview++;
  return put.apply(this,args);
};
const post=Worker.prototype.postMessage;
Worker.prototype.postMessage=function(...args){
  counts.waves++;
  return post.apply(this,args);
};
const clear=CanvasRenderingContext2D.prototype.clearRect;
CanvasRenderingContext2D.prototype.clearRect=function(...a){
  if(this.canvas.closest?.(".spectrumCurve"))counts.reads++;
  return clear.apply(this,a);
};
window.begin=()=>{
  window.counts={preview:0,reads:0,waves:0};
  const frame=(now)=>{
    window.times.push(now);
    window.timer=requestAnimationFrame(frame)
  };
  window.times=[]; window.timer=requestAnimationFrame(frame)
};
window.end=()=>{
  cancelAnimationFrame(timer);
  const delta=times.slice(1).map((x,i)=>x-times[i]).sort((a,b)=>a-b);
  return {frames:times.length,p95:delta[Math.floor(delta.length*.95)],max:delta.at(-1),
          over50:delta.filter(n=>n>50).length,...counts};
};
0
"""


async def click(page, selector):
    button = f"$({json.dumps(selector)})"
    await page.until(f"{button}?.matches(':enabled')")
    await page.run(button + ".click()")


async def shot(page, options, name):
    data = await page.call("Page.captureScreenshot", format="png")
    (options.out / f"{name}.png").write_bytes(base64.b64decode(data["data"]))


async def observe(page, app, options, label, period):
    def ticks():
        snap = {}
        for p in cast.s.family(app.pid):
            try:
                part = "desktop" if p.pid == app.pid else "program" if desk.draws(p) else "window"
                cpu = p.cpu_times()
                snap[p.pid] = (part, cpu.user + cpu.system)
            except cast.s.psutil.Error:
                pass
        return snap

    async def metrics():
        data = await page.call("Performance.getMetrics")
        return {v["name"]: v["value"] for v in data["metrics"]}

    await asyncio.sleep(1.5)
    await shot(page, options, label)
    first, before, started = ticks(), await metrics(), time.monotonic()
    await page.run("begin()")
    await asyncio.sleep(period)
    stats = await page.run("end()")
    elapsed = time.monotonic() - started
    last, after = ticks(), await metrics()
    stats["name"] = label
    stats["fps"] = round(stats["frames"] / elapsed, 1)
    stats["previewFps"] = round(stats["preview"] / elapsed, 1)
    for key in ["LayoutCount", "RecalcStyleCount", "ScriptDuration", "TaskDuration"]:
        stats[key] = round((after[key] - before[key]) / elapsed, 3)
    for k in ["desktop", "program", "window"]:
        stats[k] = round(sum(t - first[i][1] for i,(part,t) in last.items()
                             if i in first and part==k) / elapsed, 3)
    print(json.dumps(stats), flush=True)
    with (options.out / "stats.jsonl").open("a", encoding="utf8") as log:
        print(json.dumps(stats), file=log)
    return stats


async def exercise(page, app, options, port):
    await page.call("Page.enable")
    await page.call("Performance.enable")
    await page.size(options.width, options.height, 1)
    await page.until("document.readyState==='complete' && !!window.__TAURI_INTERNALS__")
    await page.run(
        "localStorage.setItem('selecta-setup-v1','done');"
        "localStorage.setItem('selecta-monitor-venue','simple'); location.reload()"
    )
    await asyncio.sleep(1.5)
    await page.until("!!document.querySelector('footer .monitorPicker')")
    await page.run(INIT)
    await page.run('ask("import")')
    await page.until('ask("library").then(v=>v.songs.length===4)')
    await page.run("attach()")
    await page.until("snap().then(ds=>ds.slice(0,4).every(d=>d.length))")
    await page.run("""(async()=>{
        for(let i=0;i<4;i++){
          await control(i,"fader",.8);await control(i,"play");
        }
      })()""")
    await page.until("snap().then(ds=>ds.filter(d=>d.playing).length===4)")
    await page.until("document.querySelectorAll('.wideWave.loaded[data-bins]').length===4")
    await observe(page, app, options, "decks", 4)
    for kind in ("visuals","master"):
        if not await page.run("!!$('footer .monitorOptions:popover-open')"):
            await click(page, "footer .monitorPicker")
        await click(page, f"footer [data-id=monitor-{kind}-right]")
        if kind=="visuals":
            await page.run("$('footer .monitorOptions:popover-open')?.hidePopover()")
            await observe(page, app, options, "visuals_only", 3)
    await page.run("$('footer .monitorOptions:popover-open')?.hidePopover()")
    await page.until("!!$('[data-monitor=master] .spectrumCurve')")
    await click(page, '[data-id=visuals]')
    await click(page, '[data-id=stream-tile]')
    await click(page, '.vjSwitch .vjTake')
    await page.until('ask("snapshot").then(v=>!!v.view)')
    await asyncio.sleep(1.2)
    await click(page, '[data-agent="visuals.close"]')
    await page.until("!!$('[data-monitor=visuals] .monitorPicture')")
    await observe(page, app, options, "preview", 4)
    status = 'ask("broadcast",{action:"status"})'
    print("Rehearsal",await page.run('ask("broadcast",{action:"rehearse"})'),flush=True)
    await page.run("location.reload()")
    await asyncio.sleep(1.2)
    await page.until("!!document.querySelector('footer .monitorPicker')")
    await page.run(INIT)
    print("Status",await page.run(status),flush=True)
    await page.until(status+'.then(x=>x?.transport?.state==="live")')
    await page.until("!!$('[data-monitor=visuals] :is(.sentPicture[data-shown=true],iframe.stageMonitor)')")
    shared = await page.run("!!$('[data-monitor=visuals] .sentPicture[data-shown=true]')")
    print("Corner picture", "shared" if shared else "second render",flush=True)
    clip = await page.run("""(()=>{const {x,y,width,height}=$('[data-monitor=visuals] .stageMonitor').getBoundingClientRect();return {x,y,width,height,scale:1}})()""")
    assert clip["width"] > 80 and clip["height"] > 42, clip
    async def picture():
        return (await page.call("Page.captureScreenshot",format="png",clip=clip))["data"]
    pictures=set()
    for i in range(5):
        pictures.add(await picture())
        await asyncio.sleep(.23)
    print("Distinct corner frames",len(pictures),flush=True)
    assert len(pictures)>=4, "No moving Program in the corner"
    # The encoder is connected before the receiver has parsed a keyframe.
    for _ in range(100):
        if "is publishing to path 'live/probe'" in (options.out/"receiver.log").read_text(errors="replace"):
            break
        await asyncio.sleep(.1)
    else:
        raise AssertionError("The loopback receiver did not see the broadcast")
    with cast.capture(options,port,"broadcast",options.seconds):
        current = await page.run(status)
        stats = await observe(page, app, options, "live",options.seconds+1)
        report = await page.run(status)
        print("Encoder",json.dumps(report),flush=True)
        assert report["transport"]["state"]=="live"
        if shared:
            assert stats["previewFps"]>10, "Too few new shared pictures"
        assert stats["reads"]>0, "No Master plot"
        assert await page.run("snap().then(ds=>ds.filter(d=>d.playing).length===4)")
        for field in ("audio_dropped","silence","retries"):
            assert report["transport"][field]==current["transport"][field], field
        assert report["missed"]==current["missed"]
    await page.run('ask("broadcast",{action:"stop"})')
    try:
        await page.run('ask("qa_exit").catch(()=>null)')
    except websockets.exceptions.ConnectionClosed:
        pass


async def main(options):
    root = options.out / "test"
    inputs(root)
    with cast.receiver(options) as port, (options.out/"window.log").open("xb") as log:
        app=sp.Popen(
            [options.test,"--ignored","--exact","rehearse_desk_stream","--nocapture"],
            cwd=options.out, env=dict(os.environ, SELECTA_DESK_STREAM_PORT=str(port),
                SELECTA_DESK_STREAM_LAB=str(root), SELECTA_SPOUT_LAB=str(root),
                WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS="--remote-debugging-port=0 --mute-audio"),
            stdin=sp.DEVNULL,stdout=log,stderr=sp.STDOUT,
        )
        try:
            async with websockets.connect(await target(root,app),max_size=None,ping_interval=None) as socket:
                page=desk.Page(socket)
                try:
                    await exercise(page, app, options, port)
                except Exception:
                    await shot(page,options,"failure")
                    raise
        finally:
            if app.poll() is None:
                cast.s.kill(app.pid)
            app.wait(10)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("test", type=Path)
    parser.add_argument("server", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--width",type=int,default=1920)
    parser.add_argument("--height",type=int,default=1080)
    parser.add_argument("--seconds",type=int,default=12,choices=range(8,61))
    args=parser.parse_args()
    args.rate,args.motion,args.audio_rate=3000,True,320
    args.test=args.test.resolve(strict=True)
    args.out=args.out.resolve()
    args.out.mkdir(parents=True)
    try:
        asyncio.run(main(args))
    finally:
        for folder in (cast.s.WORK, desk.spout.WORK):
            shutil.rmtree(folder, ignore_errors=True)
