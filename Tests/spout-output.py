"""Selecta's own Stage output against a Spout receiver in another process.

Draws on the graphics card, so it is not part of the normal checks. Build the
page (npm run build) and the desktop tests first, then give the test program
and a folder with the official SpoutDX.lib and SpoutDX.dll:

  python Tests/spout-output.py <selecta-desktop-*.exe> <spout folder> [case ...]

SELECTA_GPU_TURN names a folder that jobs on this computer take in turns.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
import psutil

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
TURN = (
    Path(os.environ["SELECTA_GPU_TURN"]) if "SELECTA_GPU_TURN" in os.environ else None
)
WORK = Path(tempfile.mkdtemp(prefix="selecta-spout-"))
COLOURS = [
    "#000000",
    "#ffffff",
    "#ff0000",
    "#00ff00",
    "#0000ff",
    "#808080",
    "#010203",
    "#101010",
    "#39dce2",
    "#ff9853",
    "#bd9aff",
    "#61e3a2",
    "#c81e5a",
    "#404040",
    "#0c131c",
    "#ebebeb",
]


def take_turn():
    for _ in range(20000):
        try:
            TURN.mkdir()
            (TURN / "owner.txt").write_text(
                f"{os.getpid()} {time.ctime()} spout-output"
            )
            return
        except FileExistsError:
            try:
                age = time.time() - TURN.stat().st_mtime
                owner = TURN / "owner.txt"
                if not owner.exists():
                    stale = age > 60
                else:
                    pid = int(
                        "".join(
                            c if c.isdigit() else " " for c in owner.read_text()
                        ).split()[0]
                    )
                    stale = age > 300 and not psutil.pid_exists(pid)
                if stale:
                    shutil.rmtree(TURN)
            except (OSError, IndexError):
                pass
            time.sleep(0.15)
    raise SystemExit("The graphics card is busy")


def free_memory():
    out = subprocess.check_output(
        ["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"]
    )
    return int(out.split()[0])


def family(pid):
    try:
        p = psutil.Process(pid)
        return p.children(recursive=True) + [p]
    except psutil.Error:
        return []


def kill(pid):
    for p in family(pid):
        try:
            p.kill()
        except psutil.Error:
            pass


class Lab:
    """The sender, in its own process with its own profile."""

    def __init__(self, exe, root=None, card=None):
        self.root = root or Path(tempfile.mkdtemp(dir=WORK))
        self.p = subprocess.Popen(
            [exe, "sends_until_told_to_quit", "--ignored", "--nocapture"],
            env=dict(
                os.environ,
                SELECTA_DIST=str(ROOT / "dist"),
                SELECTA_SPOUT_LAB=str(self.root),
                **({} if card is None else {"SELECTA_SPOUT_CARD": str(card)}),
            ),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
        )
        said = ""
        while "ready" not in (line := self.p.stdout.readline()):
            said += line
            assert line, "The sender did not start: " + said[:600]

    def ask(self, do="report", **rest):
        self.p.stdin.write(json.dumps({"do": do, **rest}) + "\n")
        self.p.stdin.flush()
        while True:
            line = self.p.stdout.readline()
            assert line, "The sender died"
            try:
                return json.loads(line)
            except ValueError:
                print("   ", line.strip())

    def start(self, venue="orbit", rate=30, **rest):
        answer = self.ask("output", venue=venue, on=True, rate=rate, **rest)
        assert not answer, answer
        until = time.time() + 70
        while time.time() < until:
            row = next(o for o in self.ask() if o["venue"] == venue)
            if row["sending"]:
                # Stands in for a computer that does not build three programs.
                for p in family(self.p.pid):
                    p.nice(psutil.HIGH_PRIORITY_CLASS)
                return row
            time.sleep(0.1)
        raise AssertionError(
            (
                row,
                [
                    [a for a in p.cmdline() if a.startswith("--type")]
                    for p in family(self.p.pid)
                ],
            )
        )

    def browser(self, kind=None):
        """The output's browser processes, by their type."""
        found = []
        for p in family(self.p.pid):
            try:
                line = p.cmdline()
            except psutil.Error:
                continue
            if "msedgewebview2" not in line[0].lower():
                continue
            if next((a[7:] for a in line if a.startswith("--type=")), None) == kind:
                found.append(p)
        return found

    def close(self):
        try:
            self.p.stdin.write('{"do":"quit"}\n')
            self.p.stdin.flush()
            self.p.wait(10)
        except Exception:
            print("    the sender had to be stopped")
        kill(self.p.pid)


class Receiver:
    def __init__(self, name, seconds, dump=False, card=None):
        self.folder = Path(tempfile.mkdtemp(dir=WORK))
        self.dump = self.folder / "dump"
        self.p = subprocess.Popen(
            [
                WORK / "receiver.exe",
                name,
                str(seconds),
                self.folder / "rows",
                self.dump if dump else "-",
            ]
            + ([str(card)] if card is not None else []),
            stdout=subprocess.PIPE,
        )
        self.p.stdout.readline()
        self.until = time.time() + seconds
        psutil.Process(self.p.pid).nice(psutil.HIGH_PRIORITY_CLASS)
        psutil.cpu_percent()

    def rows(self):
        self.p.wait(60)
        if (bad := self.folder / "rows.bad").exists():
            kept = (
                Path(os.environ.get("SELECTA_SPOUT_KEEP", self.folder))
                / f"bad-{int(time.time())}"
            )
            shutil.copy(bad, kept)
            print("    a picture that is not the page's:", kept)
        out = []
        for line in open(self.folder / "rows"):
            part = line.strip().split(",")
            if len(part) == 4:
                out.append((float(part[0]), part[1], int(part[2]), int(part[3])))
        return out


def quantile(values, q):
    values = sorted(values)
    return (
        round(values[min(len(values) - 1, int(q * len(values)))], 1) if values else None
    )


def summary(rows, settle=1000):
    """Rate, missed pictures, delay and gaps. Skips the first second."""
    pictures = [r for r in rows if r[1] == "p"]
    if not pictures:
        return dict(pictures=0)
    good = [r for r in pictures if r[2] >= 0 and r[0] > pictures[0][0] + settle]
    new = [r for i, r in enumerate(good) if not i or r[2] != good[i - 1][2]]
    gaps = [b[0] - a[0] for a, b in zip(new, new[1:])]
    span = (new[-1][0] - new[0][0]) / 1000 if len(new) > 1 else 0
    return dict(
        rate=round((len(new) - 1) / span, 1) if span else 0,
        missed=sum(max(0, b[2] - a[2] - 1) for a, b in zip(new, new[1:])),
        delay=[quantile([r[0] % 2**40 - r[3] for r in new], q) for q in (0.5, 0.95)],
        longest=round(max(gaps), 1) if gaps else None,
        ended=new[-1][0] if new else 0,
        unreadable=sum(r[2] < 0 for r in pictures),
        away=sum(r[1] == "a" for r in rows),
        opened=sum(r[1] == "o" for r in rows),
    )


def layout(name):
    return json.load(open(ROOT / f"src/stage-{name}.json", encoding="utf-8"))


def show(lab, venue="orbit", scene=None):
    answer = lab.ask(
        "visuals",
        visuals=dict(
            action="take", venue=venue, fadeMs=0, layout=scene or layout(venue)
        ),
    )
    assert not answer, answer


def check(name, ok, **facts):
    global failed
    failed += not ok
    facts.pop("ended", None)
    facts["load"] = round(psutil.cpu_percent())
    print(("ok  " if ok else "FAIL"), name, json.dumps(facts), flush=True)


# --- The cases. Each gets a fresh sender.


def rates(lab):
    show(lab), show(lab, "simple")
    for venue, name, rate in [
        ("orbit", "Selecta Orbit", 30),
        ("orbit", "Selecta Orbit", 60),
        ("simple", "Selecta", 30),
        ("simple", "Selecta", 60),
    ]:
        lab.start(venue, rate)
        s = summary(Receiver(name, 7).rows())
        check(
            f"{venue} at {rate}",
            abs(s["rate"] - rate) < rate * 0.03 and s["unreadable"] == 0,
            **s,
        )
        lab.ask("output", venue=venue, on=False)


def both(lab):
    show(lab), show(lab, "simple")
    lab.start("orbit"), lab.start("simple")
    a, b = Receiver("Selecta Orbit", 7), Receiver("Selecta", 7)
    for name, s in ("orbit", summary(a.rows())), ("simple", summary(b.rows())):
        check(
            f"both at once: {name}",
            abs(s["rate"] - 30) < 1 and s["unreadable"] == 0,
            **s,
        )
    # They share one browser.
    for p in lab.browser("gpu-process"):
        p.kill()
    time.sleep(9)
    rows = lab.ask()
    check(
        "both come back together",
        len(rows) == 2 and all(o["sending"] and o["still"] < 500 for o in rows),
        still=[o["still"] for o in rows],
        pages=[o["pages"] for o in rows],
    )


def colours(lab):
    size = 112
    zones = [
        dict(
            id=f"c{i}",
            content="blank",
            color=c,
            inset=0,
            rect=[i * 120, 200, size, size],
        )
        for i, c in enumerate(COLOURS)
    ]
    # It softens strong red, and is not what is looked at here.
    lab.ask("visuals", visuals=dict(action="limit", on=False))
    show(
        lab,
        scene=dict(
            name="colours", size=[1920, 1080], background="#202020", zones=zones
        ),
    )
    lab.start()
    r = Receiver("Selecta Orbit", 5, dump=True)
    # As Selecta's window will: asks all the time and draws what is new.
    last = shown = 0
    began = time.time()
    while time.time() < began + 4:
        now = lab.ask("small", venue="orbit")
        shown += now != last
        last = now
        time.sleep(0.01)
    lab.ask("small", venue="orbit", keep=True)
    s = summary(r.rows())
    check(
        "30 small pictures a second",
        shown > 100 and abs(s["rate"] - 30) < 1,
        shown=shown,
        **s,
    )
    whole, small = r.dump.read_bytes(), (lab.root / "small").read_bytes()
    w, h = (int.from_bytes(small[a : a + 4], "little") for a in (4, 8))
    worst = tiny = 0
    for i, c in enumerate(COLOURS):
        want = [int(c[a : a + 2], 16) for a in (1, 3, 5)]
        for y in (210, 256, 300):
            for x in (i * 120 + 10, i * 120 + 56, i * 120 + 100):
                at = (y * 1920 + x) * 4
                b, g, red, alpha = whole[at : at + 4]
                worst = max(
                    worst, 255 - alpha, *(abs(p - q) for p, q in zip((red, g, b), want))
                )
                at = 16 + (y // 2 * w + x // 2) * 4
                tiny = max(
                    tiny, *(abs(p - q) for p, q in zip(small[at : at + 3], want))
                )
    check("colours arrive unchanged", worst == 0, worst=worst)
    check(
        "Selecta's small picture is the same one",
        (w, h) == (960, 540) and tiny == 0,
        size=[w, h],
        worst=tiny,
    )


def broken(what, seconds, limit, act, back=None):
    def case(lab):
        show(lab)
        before = lab.start()
        r = Receiver("Selecta Orbit", seconds)
        time.sleep(3)
        began = time.time()
        act(lab)
        until = began + seconds - 5
        while time.time() < until and lab.ask()[0]["pages"] == before["pages"]:
            time.sleep(0.02)
        replaced = round(time.time() - began, 1)
        if back:
            time.sleep(back[0]), back[1](lab)
        rows = r.rows()
        s, after = summary(rows), lab.ask()[0]
        # Pictures that never came back leave no gap between two of them.
        s["longest"] = max(s["longest"], round(r.until * 1000 - s.pop("ended"), 1))
        news = {k: after[k] - before[k] for k in ("pages", "senders")}
        news["new_page_after"] = replaced if news["pages"] else None
        steady = (
            after["sending"]
            and after["name"] == "Selecta Orbit"
            and s["unreadable"] == 0
        )
        check(
            what,
            steady
            and s["longest"] < limit * 1000
            and (s["away"] == 0 or news["senders"] > 0),
            **s,
            **news,
        )

    return case


def end(kind):
    def act(lab):
        found = lab.browser(kind)
        assert found, f"No {kind} process"
        for p in found:
            p.kill()

    return act


def freeze(lab):
    for p in lab.browser("renderer"):
        p.suspend()


def crash_and_return(lab):
    """Selecta dies while a receiver watches, and starts again."""
    show(lab), lab.start()
    r = Receiver("Selecta Orbit", 14)
    time.sleep(2)
    kill(lab.p.pid)
    lab.p.wait()
    time.sleep(2)
    again = Lab(exe, lab.root)
    try:
        row = again.start()
        s = summary(r.rows())
        check(
            "a crashed Selecta comes back under its name",
            row["name"] == "Selecta Orbit" and s["opened"] >= 2,
            sender=row["name"],
            **s,
        )
    finally:
        again.close()


def second_copy(lab):
    show(lab), lab.start()
    other = Lab(exe)
    try:
        show(other)
        other.ask("output", venue="orbit", on=True, rate=30)
        time.sleep(4)
        row = other.ask()[0]
        check(
            "a second copy says why it does not send",
            row["fault"] == "Another Selecta is sending"
            and not row["sending"]
            and not other.browser()
            and lab.ask()[0]["sending"],
            fault=row["fault"],
        )
        lab.ask("output", venue="orbit", on=False)
        other.start()
        s = summary(Receiver("Selecta Orbit", 4).rows())
        check("and sends once the first one stops", abs(s["rate"] - 30) < 1, **s)
    finally:
        other.close()


def changed(lab):
    """Another rate or background: receivers keep the picture meanwhile."""
    show(lab), lab.start()
    r = Receiver("Selecta Orbit", 14)
    time.sleep(3)
    lab.ask("output", venue="orbit", on=True, rate=60)
    time.sleep(5)
    row = lab.ask()[0]
    s = summary(r.rows())
    check(
        "another rate keeps the sender",
        row["senders"] == 1
        and row["pages"] == 2
        and s["away"] == 0
        and s["opened"] == 1
        and s["unreadable"] == 0
        and s["longest"] < 6000,
        **s,
    )


def memory(pids):
    """Graphics memory of these processes in MB, as Windows counts it."""
    ask = "(Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage' -EA SilentlyContinue).CounterSamples | % { $_.InstanceName + ' ' + $_.CookedValue }"
    out = subprocess.run(
        ["powershell", "-NoProfile", "-Command", ask], capture_output=True, text=True
    ).stdout
    rows = (line.split() for line in out.splitlines() if line.startswith("pid_"))
    return round(sum(float(v) for k, v in rows if int(k.split("_")[1]) in pids) / 2**20)


def soak(seconds, venues, rate, stir=()):
    """One piece of a long run: memory, handles and threads at its start and
    end, and what a receiver missed. `stir` breaks something every 5 seconds."""

    def used(lab):
        me = psutil.Process(lab.p.pid)
        web = [p for p in family(lab.p.pid) if p.pid != me.pid]
        size = lambda p: p.memory_info().private / 2**20
        return dict(
            private=size(me),
            handles=me.num_handles(),
            threads=me.num_threads(),
            web=sum(map(size, web)),
            web_handles=sum(p.num_handles() for p in web),
        )

    def case(lab):
        for venue in venues:
            show(lab, venue), lab.start(venue, rate)
        for n in range(4 if stir else 0):
            stir[n % len(stir)](lab), time.sleep(5)
        time.sleep(15)
        name = dict(orbit="Selecta Orbit", simple="Selecta")[venues[0]]
        r = Receiver(name, seconds)
        first = lab.ask()
        frames = [o["frames"] for o in first]
        graphics = [memory({p.pid for p in family(lab.p.pid)})]
        rows, n = [], 0
        until, due = r.until - 4, 0
        while time.time() < until:
            # As Selecta's Program monitor does.
            lab.ask("small", venue=venues[0])
            if time.time() > due:
                due = time.time() + 5
                try:
                    rows.append(used(lab))
                except psutil.Error:
                    pass
                if stir and until - time.time() > 8:
                    stir[n % len(stir)](lab)
                    n += 1
            time.sleep(0.03)
        graphics.append(memory({p.pid for p in family(lab.p.pid)}))
        s, end = summary(r.rows()), lab.ask()
        third = len(rows) // 3
        mid = lambda part, k: sorted(row[k] for row in part)[len(part) // 2]
        grew = {
            k: [round(mid(rows[:third], k)), round(mid(rows[-third:], k))]
            for k in rows[0]
        }
        check(
            f"{seconds} s of {' and '.join(venues)} at {rate}"
            + (f", broken {n} times" if stir else ""),
            all(o["sending"] for o in end)
            and s["unreadable"] == 0
            and grew["private"][1] - grew["private"][0] < 12
            and grew["handles"][1] - grew["handles"][0] < 25
            and grew["threads"][1] - grew["threads"][0] < 6
            # Windows keeps 8 MB for each capture, and a new device needs one.
            and graphics[1] - graphics[0]
            < 100 + 10 * (end[0]["senders"] - first[0]["senders"])
            and (stir or s["longest"] < 1000),
            sent=[o["frames"] - f for o, f in zip(end, frames)],
            pages=[o["pages"] for o in end],
            senders=[o["senders"] for o in end],
            graphics=graphics,
            **grew,
            **s,
        )

    return case


def receiver_dies(lab):
    show(lab), lab.start()
    for _ in range(6):
        r = Receiver("Selecta Orbit", 30)
        time.sleep(0.7)
        r.p.kill()
    s = summary(Receiver("Selecta Orbit", 5).rows())
    check(
        "receivers that die leave nothing locked",
        abs(s["rate"] - 30) < 1 and lab.ask()[0]["senders"] == 1,
        **s,
    )


def on_and_off(lab):
    show(lab)
    r = Receiver("Selecta Orbit", 25)
    began = time.time()
    for _ in range(5):
        lab.start()
        time.sleep(0.5)
        lab.ask("output", venue="orbit", on=False)
    took = time.time() - began
    rows = r.rows()
    opened = sum(row[1] == "o" for row in rows)
    time.sleep(1)
    left = len(lab.browser())
    check(
        "five times on and off",
        opened == 5 and left == 0,
        opened=opened,
        browsers_left=left,
        seconds=round(took, 1),
    )


def cards(lab):
    show(lab)
    print("    on the usual card:", lab.start()["card"])
    lab.close()
    lab.__init__(exe, card=1)
    show(lab)
    row = lab.start()
    a, b = Receiver("Selecta Orbit", 5, card=0), Receiver("Selecta Orbit", 5, card=1)
    a, b = summary(a.rows()), summary(b.rows())
    check(
        "another card: only a receiver there gets the picture",
        a["pictures" if "pictures" in a else "rate"] == 0 and b["rate"] > 10,
        card=row["card"],
        first=a,
        second=b,
    )


def shaders(lab):
    """A shader on every screen, counted by the sender: a card that cannot
    keep up makes the picture softer, and the numbers in it unreadable."""
    scene = layout("orbit")
    for zone in scene["zones"]:
        if zone["content"] == "show":
            zone |= dict(content="shader", scene="liquid")
    show(lab, scene=scene)
    lab.start(rate=60)
    time.sleep(8)
    first, began, longest = lab.ask()[0], time.time(), 0
    while time.time() < began + 10:
        longest = max(longest, lab.ask()[0]["still"])
        time.sleep(0.01)
    last = lab.ask()[0]
    rate = (last["frames"] - first["frames"]) / (time.time() - began)
    news = last["pages"] + last["senders"]
    check(
        "shaders on every screen",
        rate > 50 and news == 2,
        rate=round(rate, 1),
        longest=longest,
    )


def nothing_taken(lab):
    row = lab.start()
    s = summary(Receiver("Selecta Orbit", 3).rows())
    check("a venue without a Take still has a sender", row["sending"], **s)


def clear(lab):
    """Nothing behind the zones, with and without the limiter, which gives back
    a picture without gaps. The page has no numbers on its top edge here."""
    zones = [
        dict(
            **dict(id="half", content="blank", color="#ffffff", inset=0),
            **dict(rect=[400, 300, 200, 200], opacity=0.5, overlay=True),
        ),
        dict(
            id="full",
            content="blank",
            color="#336699",
            inset=0,
            rect=[800, 300, 200, 200],
        ),
    ]
    scene = dict(name="clear", size=[1920, 1080], background="#ff0000", zones=zones)
    for limit in (True, False):
        lab.ask("visuals", visuals=dict(action="limit", on=limit))
        show(lab, scene=scene)
        lab.start(clear=True)
        r = Receiver("Selecta Orbit", 3, dump=True)
        r.rows()
        whole = r.dump.read_bytes()
        at = {
            name: tuple(whole[(y * 1920 + x) * 4 : (y * 1920 + x) * 4 + 4])
            for name, x, y in [
                ("first", 0, 0),
                ("gap", 1500, 900),
                ("half", 500, 400),
                ("full", 900, 400),
            ]
        }
        near = lambda a, b: all(abs(p - q) <= 3 for p, q in zip(a, b))
        check(
            f"a clear background, limiter {'on' if limit else 'off'}",
            at["gap"] == (0, 0, 0, 0)
            and 0 < at["first"][3] < 20
            and near(at["half"], (128, 128, 128, 128))
            and near(at["full"], (153, 102, 51, 255)),
            **at,
        )
        lab.ask("output", venue="orbit", on=False)


cases = dict(
    clear=clear,
    rates=rates,
    both=both,
    colours=colours,
    graphics=broken("the graphics process dies", 16, 6, end("gpu-process")),
    page=broken("the page's process dies", 12, 6, end("renderer")),
    browser=broken("the whole browser dies", 16, 6, end(None)),
    frozen=broken("the page freezes", 30, 20, freeze),
    device=broken(
        "the graphics device is lost", 9, 2, lambda lab: lab.ask("lose", venue="orbit")
    ),
    twice=broken(
        "the graphics device is lost while the page is new",
        14,
        8,
        lambda lab: lab.ask("lose_both", venue="orbit"),
    ),
    changed=changed,
    crash=crash_and_return,
    copy=second_copy,
    receivers=receiver_dies,
    toggle=on_and_off,
    cards=cards,
    empty=nothing_taken,
    shaders=shaders,
)

# Only by name.
long = dict(
    steady=soak(170, ["orbit"], 60),
    pair=soak(170, ["orbit", "simple"], 30),
    stirred=soak(
        150,
        ["orbit"],
        30,
        [
            end("gpu-process"),
            lambda lab: lab.ask("lose", venue="orbit"),
            end("renderer"),
            lambda lab: lab.ask("lose_both", venue="orbit"),
        ],
    ),
)


def build_receiver(sdk):
    vs = (
        Path(os.environ["ProgramFiles"])
        / "Microsoft Visual Studio/2022/Community/VC/Auxiliary/Build/vcvars64.bat"
    )
    # The receiver uses Spout's own released library, not the copy in Selecta.
    source, vendor = (
        HERE / "spout-receiver.cpp",
        ROOT / "src-tauri/vendor/spout-2.007.018",
    )
    bat = WORK / "build.bat"
    bat.write_text(
        f'@call "{vs}" >nul\n@cl /nologo /O2 /EHsc /MD /I"{vendor}" "{source}" "{Path(sdk).resolve()}\\SpoutDX.lib" /Fe:receiver.exe\n'
    )
    subprocess.run([bat], cwd=WORK, check=True, stdout=subprocess.DEVNULL)
    shutil.copy(Path(sdk) / "SpoutDX.dll", WORK)


if __name__ == "__main__":
    exe, sdk, *names = sys.argv[1:]
    failed = 0
    build_receiver(sdk)
    try:
        for name in names or cases:
            if TURN:
                take_turn()
            lab = None
            try:
                if (left := free_memory()) < 12288:
                    raise SystemExit(f"Only {left} MB of graphics memory free")
                lab = Lab(exe)
                (cases | long)[name](lab)
            except AssertionError as e:
                check(name, False, error=str(e))
            finally:
                if lab:
                    lab.close()
                if TURN:
                    shutil.rmtree(TURN, ignore_errors=True)
    finally:
        me = psutil.Process()
        for p in me.children(recursive=True):
            p.kill()
        time.sleep(1)
        shutil.rmtree(WORK, ignore_errors=True)
    raise SystemExit(failed)
