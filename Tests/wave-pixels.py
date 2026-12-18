"""Sample pixels from just our lab window with native PrintWindow. No desktop capture."""
from pathlib import Path
import ctypes as C
from ctypes import wintypes as W
import json
import math
import statistics
import subprocess
import sys
import zlib
from concurrent.futures import ThreadPoolExecutor
import time

import lab_window as lab
from room_lab import read, digest

WIDTH, HEIGHT, RATE = 1920, 234, 60


def sample(proc, hwnd, stash, stamps, pool):
    dc=lab.getdc(hwnd)
    mem=lab.newdc(dc)
    bmp=lab.bitmap(dc,WIDTH,HEIGHT)
    prev=lab.select(mem,bmp)
    data=C.create_string_buffer(WIDTH*HEIGHT*4)
    fmt=lab.Info(C.sizeof(lab.Info),WIDTH,-HEIGHT,1,32)
    owner=W.DWORD()
    box=W.RECT()
    start=now=time.perf_counter()
    try:
        while proc.poll() is None and time.perf_counter()-start<26:
            lab.getpid(hwnd,C.byref(owner))
            if owner.value!=proc.pid or not lab.rect(hwnd,C.byref(box)) or box.right!=WIDTH: break
            a=time.time_ns()/1e6
            if not lab.capture(hwnd,mem,3):break
            b=time.time_ns()/1e6
            lab.select(mem,prev)
            if lab.getbits(mem,bmp,0,HEIGHT,data,C.byref(fmt),0)!=HEIGHT:break
            lab.select(mem,bmp)
            stamps.append(((a+b)/2,b-a))
            stash.append(pool.submit(zlib.compress, data.raw, 1))
            now+=1/RATE
            left=now-time.perf_counter()
            if left>0: time.sleep(left)
            elif left< -1/RATE: now=time.perf_counter()
    finally:
        lab.select(mem,prev)
        lab.freeobj(bmp)
        lab.deldc(mem)
        lab.freedc(hwnd,dc)


def capture(root,app,stash):
    proc=subprocess.Popen([app/"Selecta.exe","--lab",root/"one","motion-one"],cwd=app)
    stamps=[]
    try:
        start=time.monotonic()
        area=W.RECT()
        while proc.poll() is None and time.monotonic()-start<30:
            h=lab.window(proc.pid)
            if h and lab.rect(h,C.byref(area)) and area.right==WIDTH and area.bottom==1080:
                # Keep disk flushes out of the capture loop.
                with ThreadPoolExecutor(max_workers=2) as pool:
                    sample(proc,h,stash,stamps,pool)
                break
            time.sleep(.03)
        assert proc.wait(timeout=65)==0
        r=read(root/"one"/"motion-one.json")
        assert r["ok"] and len(stamps)>150, (r.get("error",""),len(stamps))
        return r,stamps
    finally:
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)


# At 174 BPM across 16 beats, this 1920 px lane should move 348 px/s.
# Match interior columns in a region away from the stationary playhead.
# Compare binary silhouettes and band transitions across all four lanes.
# The search uses neither clock data nor the expected movement.
table=bytes(0 if x<71 else 1 if x<148 else 3 if x<202 else 7 for x in range(256))
span=831
mask=(1<<(8*(span-104)))-1

def rows(raw):
    for lane in range(4):
        for y in range(59+lane*45,96+lane*45,3):
            start=(WIDTH*y+1028)*4+1
            yield int.from_bytes(raw[start:start+4*span:4].translate(table),"little")


def movement(old,new):
    center=[(r>>(8*52))&mask for r in old]
    def distance(n):
        shift=(52-n)*8
        return sum((x^((y>>shift)&mask)).bit_count() for x,y in zip(center,new))
    return min(range(-12,49),key=lambda x:(distance(x),abs(x)))


def summarize(samples):
    assert len(samples)>=2
    start=samples[0][0]
    gaps=[b[0]-a[0] for a,b in zip(samples,samples[1:])]
    moves=[x for _,_,x in samples[1:]]
    seconds=(samples[-1][0]-start)/1000
    changed=[start]+[t for t,_,x in samples[1:] if x]+[samples[-1][0]]
    return {
        "captures":len(samples),
        "different":sum(x!=0 for x in moves),
        "backwards":sum(x<0 for x in moves),
        "captureHz":round(len(gaps)/seconds,2),
        "medianCaptureMs":round(statistics.median(x[1] for x in samples),2),
        "medianGapMs":round(statistics.median(gaps),2),
        "maxGapMs":round(max(gaps),2),
        "maxChangeGapMs":round(max(b-a for a,b in zip(changed,changed[1:])),2),
        "pixels":sum(moves),
        "pixelsPerSecond":round(sum(moves)/seconds,2)
    }


def check(root,app,r,stamps,stash):
    first=r["phases"]["steady"][0]
    end=r["phases"]["sliders"][1]
    selection=[i for i,(t,_) in enumerate(stamps) if first<=t<end]
    assert len(selection)>=170,(first,end,stamps[:2],stamps[-2:])
    old=None
    samples=[]
    rate=(len(selection)-1)*1000/(stamps[selection[-1]][0]-stamps[selection[0]][0])
    encoder=subprocess.Popen([
       "ffmpeg","-v","error","-nostdin","-f","rawvideo","-pix_fmt","bgra","-s",f"{WIDTH}x{HEIGHT}",
       "-r",str(rate),"-i","pipe:0","-c:v","libx264","-preset","fast","-threads","3",
       "-crf","14","-pix_fmt","yuv420p","-movflags","+faststart",str(root/"lanes.mp4")
    ],stdin=subprocess.PIPE,creationflags=subprocess.CREATE_NO_WINDOW)
    with encoder:
        for i in selection:
            raw=zlib.decompress(stash[i].result())
            new=list(rows(raw))
            move=movement(old,new) if old is not None else 0
            samples.append([*stamps[i],move])
            old=new
            encoder.stdin.write(raw)
        encoder.stdin.close()
        assert encoder.wait(timeout=35)==0
    def between(a,b):
        return [x for x in samples if a<=x[0]<=b]
    report=dict(
       source="PID-filtered PrintWindow captures of four waveform lanes. No physical display measurement.",
       video="All sampled frames in order at the mean capture rate. No interpolation. Timestamps in pixels.json.",
       expected=WIDTH*174/60/16,
       video_sha256=digest((root/"lanes.mp4").read_bytes()),
       exe_sha256=digest((app/"Selecta.exe").read_bytes()),
       scenarios={p:summarize(between(*r["phases"][p])) for p in ("steady","window","sliders")},
       stalls=[summarize(between(a,b)) for a,b in r["stalls"]],
    )
    print(json.dumps(report,indent=2))
    (root/"pixel-report.json").write_text(json.dumps(report,indent=2)+"\n")
    (root/"pixels.json").write_text(json.dumps(samples))
    for name,case in report["scenarios"].items():
        assert math.isclose(case["pixelsPerSecond"],report["expected"],rel_tol=.1),(name,case)
        assert case["maxChangeGapMs"]<90,(name,case)
    for stall in report["stalls"]:
        assert stall["different"]>=2 and stall["pixels"]>8,stall


def main():
    root=Path(sys.argv[1]).resolve()
    app=Path(sys.argv[2]).resolve(strict=True)
    root.mkdir(parents=True,exist_ok=False)
    stash=[]
    r,stamps=capture(root,app,stash)
    check(root,app,r,stamps,stash)


if __name__=="__main__":
    main()
