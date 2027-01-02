// Paired desktop trials use the same driver as the single-window scenarios.
import { blank, send, type Side, type Snapshot } from "./api";
import {
  ab,
  check,
  click,
  invitePeer,
  joinPeer,
  key,
  lib,
  live,
  selector,
  sleep,
  snap,
  until,
  wait,
  type Report,
} from "./trial-driver";

function duetControls(me: 0 | 1, flx: boolean, notes: Report) {
  const hardware: { at: number; packets: number[][] }[] = [];
  if (flx) notes.hardware = hardware;
  function midi(...packets: number[][]) {
    hardware.push({ at: Date.now(), packets });
    return send("qa_midi", { packets });
  }
  const button = (n: number) => [
    [0x90 + me, n, 127],
    [0x90 + me, n, 0],
  ];
  const fader = (n: number, v: number) => [
    [0xb0 + me, n, v >> 7],
    [0xb0 + me, n + 32, v & 127],
  ];
  // A press of the mouse. Without one the start counts as an assistant's.
  const press = async () => {
    const play = await wait(
      () => document.querySelector(selector("play" + me) + ":enabled"),
      "Play",
    );
    play.dispatchEvent(
      new PointerEvent("pointerdown", {
        pointerType: "mouse",
        isPrimary: true,
        bubbles: true,
      }),
    );
    await sleep(120);
  };
  const playButton = () => (flx ? midi(...button(11)) : press());
  return { midi, button, fader, playButton, flx };
}
type Controls = ReturnType<typeof duetControls>;

async function joinDuet(host: boolean, split: boolean) {
  if (host) await invitePeer(split ? "room" : "pair");
  else await wait(joinPeer, "private invitation", 22000);
  if (split) {
    await until(
      "both live",
      (s) => s.room?.group?.people.filter((p) => p.live).length === 2,
    );
  }
  const initial = await until(
    "connected",
    (s) =>
      s.room?.online &&
      s.room.role ===
        (split ? (host ? "dj-1" : "dj-2") : host ? "host" : "friend"),
  );
  check(!initial.record, "the local recorder must start off");
  return initial;
}

async function prepareDuet(
  host: boolean,
  split: boolean,
  me: 0 | 1,
  firstRecorder: string,
  { midi, button, fader, flx }: Controls,
  notes: Report,
) {
  const list = await lib();
  if (split) {
    notes.local = list.demos;
    check(
      list.songs.length === 2 && list.demos.length === 2,
      "disjoint local library",
    );
  }
  const initial = await joinDuet(host, split);
  notes.actor = initial.room?.role;
  notes.firstRecorder = firstRecorder;
  const t = list.songs.find((x) => x.id === list.demos[split ? 0 : me])!;
  await send("control", {
    change: { side: me, id: t.id, rev: 1, marks: t.marks, op: "select" },
  });
  const edits = await until("both local edits", (s) =>
    ab(s).every((d, i) => d.length && !s.room?.group?.decks[i]?.waiting),
  );
  const selected = ab(edits).map((d) => d.id);
  if (split) {
    check(
      selected[me] === t.id && !list.demos.includes(selected[1 - me]),
      "expected one remote edit",
    );
    notes.selected = selected;
  }
  if (!host) {
    if (flx) await midi(...button(84), ...fader(15, 0));
    else {
      await click("cue1");
      await live(1, "low", 0);
    }
  }
  const loaded = await until(
    "closed B",
    (s) => s.view.board.decks[1].low === 0 && s.view.board.decks[1].fader === 0,
  );
  check(loaded.view.phones.cue[1] === !host, "nonlocal cue");
  check(Math.abs(loaded.wait! - 16) < 0.001, "wrong countdown");
  return { list, selected, loaded };
}

async function setSnap(me: 0 | 1, on: boolean) {
  const lit = () =>
    document
      .querySelector(selector("quant" + me))
      ?.getAttribute("aria-pressed") === String(on);
  if (!lit()) await click("quant" + me);
  await wait(lit, "quantize button");
}

function barClock(host: boolean, loaded: Snapshot, notes: Report) {
  // No shared epoch, injected sample targets or scheduled requests.
  // Estimate lead from the live room display, then issue ordinary controls.
  const timings: number[][] = [];
  const probes: Record<string, unknown>[] = [];
  notes.probes = probes;
  notes.timings = timings;
  notes.scheduling = [
    loaded.room?.control_scheduled,
    loaded.room?.socket_scheduled,
  ];
  async function bar(n: number) {
    const goal = Math.round((n * 48000 * 240) / 174);
    const start = performance.now();
    let previous = start;
    for (;;) {
      const sent = performance.now();
      const s = await snap();
      const received = performance.now(),
        interval = received - previous;
      previous = received;
      check(s.room?.online, "connection interrupted");
      const p = s.view.board.decks[0].pos;
      const lead = s.room.lead_ms + (host ? 0 : 0.5 * s.room.rtt_ms);
      // Use the same manual tap window as the countdown.
      const readback = (received - sent) / 2;
      const left = (goal - p) / 48 - lead - readback;
      if (left <= 0) {
        probes.push({
          bar: n,
          deckFrame: p,
          remainingMs: (goal - p) / 48,
          roundTripMs: s.room.rtt_ms,
          leadMs: s.room.lead_ms,
          snapMs: received - sent,
          intervalMs: interval,
          late: s.late,
        });
        timings.push([n, p, lead]);
        return;
      }
      check(performance.now() - start < 54000, "missed bar " + n);
      await sleep(Math.min(180, Math.max(1, left - 20 - readback)));
    }
  }
  return bar;
}

async function bringInB(
  bar: ReturnType<typeof barClock>,
  { playButton, midi, fader, flx }: Controls,
) {
  if (flx) await midi(...fader(19, 16383), ...fader(15, 8192));
  // The other DJ's X swaps the bass of both decks.
  else key("m");
  await bar(40);
  if (flx) await midi(...fader(19, 0));
  else key("m");
  await bar(44);
  if (flx) await midi(...fader(19, 16383));
  else key("m");
  await bar(48);
  await playButton();
}

async function playDuet(
  host: boolean,
  bar: ReturnType<typeof barClock>,
  controls: Controls,
) {
  const { playButton, midi, fader, flx } = controls;
  if (!host) {
    await bar(16);
    await playButton();
  }
  await bar(32);
  // Use the desk's actual shortcuts in both modes. An extra readback
  // between seeing the target and pressing the key can delay a gesture.
  if (host) {
    if (flx) await midi(...fader(15, 0));
    else key("x");
  } else await bringInB(bar, controls);
  await bar(50);
  if (host) await playButton();
}

export async function duet(name: string, notes: Report) {
  const host = name.endsWith("host");
  const split = name.includes("-room-");
  const firstRecorder = name.startsWith("flip-") ? "friend" : "host";
  const snapButtons = name.includes("-beat-");
  notes.snapButtons = snapButtons;
  const me = host ? 0 : 1;
  const flx = name.includes("-flx10-");
  const controls = duetControls(me, flx, notes);
  const { list, selected, loaded } = await prepareDuet(
    host,
    split,
    me,
    firstRecorder,
    controls,
    notes,
  );
  await setSnap(me, snapButtons);
  const early = firstRecorder === (host ? "host" : "friend");
  if (!early) await sleep(700);
  const take = await send<string>("start", { replay: true, wav: true });
  notes.recorderStarted = Date.now();
  notes.take = take;
  await sleep(early ? 1900 : 1200);
  if (host) await controls.playButton();
  await until("A on air", (s) => s.view.board.decks[0].playing);
  await playDuet(host, barClock(host, loaded, notes), controls);
  const done = await until("both paused", (s) =>
    s.view.board.decks.every((d) => !d.playing),
  );
  await sleep(410);
  check(!done.record?.[3], "writer fell behind");
  check(done.room?.missed === 0, "control gap");
  notes.late = done.late;
  notes.missed = done.room?.missed;
  notes.starts = ab(done).map((d) => d.starts);
  notes.rtt = done.room?.rtt_ms;
  check(
    done.view.board.decks.slice(2).every((d) => !d.starts && !d.length),
    "unexpected C or D move",
  );
  check(
    ab(done).every(
      (d, i) =>
        d.starts === 1 && d.id === (split ? selected[i] : list.demos[i]),
    ),
    "wrong or doubled start",
  );
  if (split) {
    const g = done.room!.group!;
    notes.waits = g.waits;
    notes.misses = g.misses;
    notes.duringPlay = g.during_play;
    notes.received = g.received;
    notes.sent = g.sent;
  }
  await send("stop");
  await sleep(600);
}

async function connectPair(name: string, notes: Report) {
  const host = name === "host";
  const list = await lib();
  const select = async (side: Side, n: number) => {
    const t = list.songs.find(
      (t) =>
        t.title ===
        ["Glass Orchard", "Daybreak Wire", "Thread the Rain", "Apricot Static"][
          n
        ],
    )!;
    await send("control", {
      change: { op: "select", side, id: t.id, marks: t.marks },
    });
  };
  if (host) await invitePeer();
  else await wait(joinPeer, "loopback invite");
  const welcome = await until(
    "connection",
    (s) => s.room?.role === name && s.room.online,
  );
  check(
    welcome.view.board.decks.every((d) => d.id === blank),
    "decks not empty",
  );
  check(!welcome.record, "recording started on join");
  notes.actor = welcome.room?.role;
  notes.sameTitle = list.songs.find((x) => x.title === "Daybreak Wire")!.id;
  if (!host) {
    await sleep(400);
    await select(0, 0);
    await until("A ready", (s) => s.view.board.decks[0].length);
    const playTarget = await wait(
      () =>
        document.querySelector<HTMLButtonElement>(
          selector("play0") + ":enabled",
        ),
      "visible A Play",
    );
    check(
      playTarget.getAttribute("aria-label") === "Play 1",
      "unexpected transport before first press",
    );
    notes.readyButton = true;
    await click("play0");
  }
  const rolling = await until("A live", (s) => s.view.board.decks[0].playing);
  return { host, list, select, rolling };
}
type Pair = Awaited<ReturnType<typeof connectPair>>;
type Mark = (what: string, s: Snapshot) => void;

async function replaceEdit(
  { host, list, select }: Pair,
  notes: Report,
  mark: Mark,
) {
  if (!host) {
    await click("cue1");
    await select(1, 1);
  }
  const rejected = await until(
    "wrong edit",
    (s) =>
      s.room?.message.includes("exact edit") && !s.view.board.decks[1].length,
  );
  notes.rejected = rejected.room?.message;
  mark("differentEdit", rejected);
  await wait(
    () =>
      document
        .querySelector(".stacked .b .emptyWave .bad")
        ?.textContent?.includes("exact edit"),
    "persistent edit explanation",
  );
  if (!host) {
    await sleep(260);
    await select(1, 2);
    await until("loading old B", (s) => s.plan?.decks[1].rev === 2);
    await select(1, 3);
    const waiting = await until(
      "loading new B",
      (s) => s.view.board.decks[1].rev === 3 && !s.view.board.decks[1].length,
    );
    mark("newBLoading", waiting);
    const blocked = await wait(
      () =>
        document.querySelector<HTMLButtonElement>(
          selector("play1") + ":disabled",
        ),
      "disabled B Play",
    );
    blocked.dispatchEvent(
      new PointerEvent("pointerdown", {
        isPrimary: true,
        button: 0,
        bubbles: true,
      }),
    );
    blocked.click();
    key("l");
    for (const op of ["seek", "play"]) {
      const refused = await live(1, op, 1059310)
        .then(() => false)
        .catch(() => true);
      check(refused, "accepted unprepared " + op);
    }
    notes.blocked = true;
  }
  const bReady = await until("B ready", (s) => s.view.board.decks[1].length);
  mark("replacementReady", bReady);
  await sleep(1200);
  const checkB = await snap();
  const b = checkB.view.board.decks[1];
  check(
    b.id === list.songs.find((x) => x.title === "Apricot Static")!.id &&
      !b.playing &&
      b.starts === 0,
    "wrong or automatic start",
  );
  check(checkB.view.phones.cue[1] === !host, "private cue crossed the link");
}

async function reconnect({ host }: Pair, notes: Report, mark: Mark) {
  if (!host) {
    await sleep(370);
    await live(1, "fader", 1);
    await send("qa_duplicate");
  }
  const started = await until("B starts", (s) => s.view.board.decks[1].playing);
  mark("freshPress", started);
  notes.before = ab(started).map((d) => d.pos);
  if (!host) {
    await sleep(450);
    await send("qa_cut");
  }
  mark("offline", await until("link down", (s) => !s.room?.online));
  const back = await until(
    "link restored",
    (s) => s.room?.online && s.room.reconnects > 0,
  );
  mark("restored", back);
  await sleep(390);
  const end = await snap();
  notes.after = ab(end).map((d) => d.pos);
  notes.starts = ab(end).map((d) => d.starts);
  notes.reconnects = end.room?.reconnects;
  notes.late = end.late;
  notes.missed = end.room?.missed;
  notes.stale = end.room?.stale;
  check(
    end.view.board.decks.slice(2).every((d) => !d.starts && !d.length),
    "unexpected C or D move",
  );
  check(end.room?.missed === 0, "command gap");
  notes.rtt = end.room?.rtt_ms;
  notes.edits = ab(end).map((d) => d.id);
  notes.owners = ab(end).map((d) => d.owner);
  check(
    ab(end).every(
      (d, i) =>
        d.playing && d.pos > started.view.board.decks[i].pos && d.starts === 1,
    ),
    "continuity failed",
  );
  await sleep(400);
}

export async function pairTrial(name: string, notes: Report) {
  const pair = await connectPair(name, notes);
  const { rolling } = pair;
  const faults: Record<string, number> = {};
  const mark = (what: string, s: Snapshot) => {
    faults[what] = s.view.at - rolling.view.at;
  };
  notes.faultFramesFromFirstObservedPlay = faults;
  await replaceEdit(pair, notes, mark);
  await reconnect(pair, notes, mark);
}
