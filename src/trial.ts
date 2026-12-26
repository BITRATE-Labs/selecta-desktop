// Runs only when a packaged desktop is explicitly launched in an isolated --lab profile.
import {
  send,
  type Snapshot,
  type Library,
  type Take,
  type Song,
  type Side,
  blank,
} from "./api";
const sleep = (n: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, n));
const selector = (id: string) => '[data-id="' + id + '"]';
function check(ok: unknown, msg: string): asserts ok {
  if (!ok) throw Error(msg);
}
async function wait<T>(
  read: () => T | Promise<T>,
  name: string,
  limit = 12000,
): Promise<NonNullable<T>> {
  const t = performance.now();
  while (performance.now() - t < limit) {
    const x = await read();
    if (x) return x;
    await sleep(45);
  }
  throw Error("Timeout · " + name);
}
const snap = () => send<Snapshot>("snapshot");
const until = (name: string, p: (s: Snapshot) => unknown) =>
  wait(async () => {
    const s = await snap();
    return p(s) ? s : null;
  }, name);
async function click(id: string) {
  if (id === "recording-settings" && !document.querySelector(selector(id)))
    await click("menu-Session");
  if (id === "midi-settings" && !document.querySelector(selector(id)))
    await click("menu-File");
  if (
    ["import", "folders", "xml", "linked-libraries"].includes(id) &&
    !document.querySelector(selector(id))
  )
    await click("menu-Library");
  const el = await wait(() => {
    const b = document.querySelector<HTMLButtonElement>(selector(id));
    // An ancestor fieldset can disable a native button even when its own
    // disabled property is false. Wait for the same target as a real press.
    return b?.matches(":enabled") ? b : null;
  }, id);
  el.click();
  await sleep(120);
}
function key(k: string) {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: k }));
  window.dispatchEvent(new KeyboardEvent("keyup", { key: k }));
}
function input(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const lib = () => send<Library>("library");
const takes = () => send<Take[]>("takes");
const out = (side: Side, n: number) =>
  document.querySelector(
    '[data-signal="' + side + "." + (n === 1 ? "low" : "fader") + '"] output',
  )?.textContent;
const ab = (s: Snapshot) => s.view.board.decks.slice(0, 2);
const area = (selector: string) => {
  const { x, y, width, height } = document
    .querySelector(selector)!
    .getBoundingClientRect();
  return { x, y, width, height };
};
function layoutCheck() {
  return Object.fromEntries(
    [
      "header",
      ".stacked",
      ".deck.a",
      ".deck.b",
      ".deck.c",
      ".deck.d",
      ".mixer",
      ".crate",
      ".timeline",
      ".channelGain",
      ".instruments",
      ".helpers",
      ".loopPads",
      ".filters",
    ].flatMap((q) => {
      const el = document.querySelector(q);
      return el
        ? [
            [
              q,
              {
                ...area(q),
                extraWidth: el.scrollWidth - el.clientWidth,
                extraHeight: el.scrollHeight - el.clientHeight,
              },
            ],
          ]
        : [];
    }),
  );
}
async function live(i: Side, k: string, v = 0) {
  const d = (await snap()).view.board.decks[i];
  await send("control", {
    change: { side: i, id: d.id, rev: d.rev, op: k, value: v },
  });
}
async function rowMenu(row: Element) {
  row.dispatchEvent(
    new MouseEvent("contextmenu", {
      button: 2,
      cancelable: true,
      bubbles: true,
    }),
  );
  return wait(
    () =>
      document.querySelector<HTMLDialogElement>(
        'dialog[aria-label="Track actions"][open]',
      ),
    "track menu",
  );
}
async function loadRow(i: Side, id: string, scope = "") {
  const row = await wait(
    () => document.querySelector(scope + '.song[data-track="' + id + '"]'),
    "track row " + i,
  );
  const menu = await rowMenu(row);
  const load = await wait(
    () =>
      menu.querySelector<HTMLButtonElement>('[data-load="' + i + '"]:enabled'),
    "load action " + i,
  );
  load.click();
  await wait(() => !menu.open, "menu closed");
}
export const harness = {
  loadRow,
  lib,
  snap,
  until,
  click,
  sleep,
  wait,
  input,
  takes,
  live,
  layoutCheck,
};
export async function trial(name: string) {
  // Idle lab windows, for looking at the app by hand and for
  // Tests/voice-pair.mjs, which drives two of them; they never exit.
  if (
    name === "look" ||
    name === "internet-voice" ||
    name === "beatport-signin"
  )
    return;
  const notes: Record<string, unknown> = { scenario: name };
  const report = async (result: Record<string, unknown>) =>
    send("qa_result", {
      result: {
        ...result,
        ignoredPhysicalInput: (
          window as Window & { labInput?: Record<string, number> }
        ).labInput,
      },
    });
  try {
    await wait(
      () =>
        document.querySelector(
          name === "meters-one" ||
            name === "drops-one" ||
            name === "replay-one" ||
            name === "auto-empty" ||
            name.startsWith("updates-") ||
            name.startsWith("internet-") ||
            name.startsWith("pointers-")
            ? ".emptyLibrary"
            : name === "libraries-one"
              ? ".emptyLibrary,.song"
              : ".song",
        ),
      "initial library",
      name.startsWith("auto-") ? 45000 : 12000,
    );
    notes.screen = [
      innerWidth,
      innerHeight,
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight,
    ];
    notes.initial = (await snap()).audio;
    check(
      !document.querySelector(selector("quant0")),
      "timing aid shown by default",
    );
    check(
      !(await snap()).record && !!document.querySelector(selector("record")),
      "Record must require a press",
    );
    await sleep(130);
    if (name.startsWith("internet-")) {
      const { hosted } = await import("./hosted-test");
      await hosted(name === "internet-one", notes, harness);
    } else if (name.startsWith("libraries-")) {
      const { checkCollections } = await import("./collections-test");
      await checkCollections(name === "libraries-restart", notes, harness);
    } else if (name === "replay-one") {
      const { testScrub } = await import("./replay-test");
      await testScrub(notes, harness);
    } else if (name === "drops-one") {
      const { testDrops } = await import("./drops-test");
      await testDrops(notes, harness);
    } else if (name === "meters-one") {
      const { testMeters } = await import("./meters-test");
      await testMeters(notes, harness);
    } else if (name.startsWith("pointers-")) {
      const { testPointers } = await import("./pointers-test");
      await testPointers(name.endsWith("host"), notes, harness);
    } else if (name.startsWith("beatport-index-")) {
      const { testIndex } = await import("./music-folders-test");
      await testIndex(name, notes, harness);
    } else if (name.startsWith("beatport-")) {
      const { testBeatport } = await import("./beatport-test");
      await testBeatport(name, notes, harness);
    } else if (name === "tracklist-one") {
      const { tracklistTest } = await import("./tracklist-test");
      await tracklistTest(notes, harness);
    } else if (name.startsWith("set-pass-")) {
      const { setPass } = await import("./set-pass-test");
      await setPass(name, notes, harness);
    } else if (name.startsWith("tempo-")) {
      const { tempoTest } = await import("./tempo-test");
      await tempoTest(name, notes, harness);
    } else if (name.startsWith("rates-")) {
      const { rateTest } = await import("./rates-test");
      await rateTest(name, notes, harness);
    } else if (name.startsWith("group-")) {
      const { groupTest } = await import("./group-test");
      await groupTest(name, notes, harness);
    } else if (name === "faders-one") {
      const { measureFaders } = await import("./fader-test");
      await measureFaders(notes, harness);
    } else if (name.startsWith("auto-")) {
      const { automaticLibrary } = await import("./auto-library-test");
      await automaticLibrary(name, notes, harness);
    } else if (name === "motion-one") {
      const { runMotion } = await import("./motion-test");
      await runMotion(notes, harness);
    } else if (name.startsWith("mapping-")) {
      const { learnTest } = await import("./midi-learn-test");
      await learnTest(name, notes, harness);
    } else if (name.startsWith("resize-")) {
      const { resizeLibrary } = await import("./library-resize-test");
      await resizeLibrary(name, notes, harness);
    } else if (name === "diagnostics-one") {
      const { diagnosticTest } = await import("./diagnostics-test");
      await diagnosticTest(notes, harness);
    } else if (name.startsWith("updates-")) {
      const { updateTest } = await import("./update-test");
      await updateTest(name, notes, harness);
    } else if (name.startsWith("connections-")) {
      const { servicesTest } = await import("./services-test");
      await servicesTest(name, notes, harness);
    } else if (name === "tools-one") {
      const { deckTools } = await import("./deck-tools-test");
      await deckTools(notes, harness);
    } else if (name === "displays-one") {
      const { displayTest } = await import("./display-test");
      await displayTest(notes, harness);
    } else if (name === "monitor-one") {
      const { monitorTest } = await import("./headset-test");
      await monitorTest(notes, harness);
    } else if (name.startsWith("cuts-")) {
      const { sampleTest } = await import("./sampler-test");
      await sampleTest(name, notes, harness);
    } else if (name.startsWith("usage")) {
      const { usageTest } = await import("./usage-test");
      await usageTest(name, notes, harness);
    } else if (name.startsWith("roles-")) {
      const { membership } = await import("./room-people-test");
      await membership(name, notes, harness);
    } else if (name.startsWith("circle-")) {
      const { circle } = await import("./session-test");
      await circle(name, notes, harness);
    } else if (name.startsWith("flx10") || name.startsWith("flx-models")) {
      const { controllerTest } = await import("./controller-test");
      await controllerTest(name, notes, harness);
    } else if (["instruments", "importxml", "relink", "fx"].includes(name)) {
      const { collection } = await import("./collection-test");
      await collection(name, notes, harness);
    } else if (["four", "restore", "small"].includes(name)) {
      const { workspace } = await import("./workspace");
      await workspace(name, notes, harness);
    } else if (name.startsWith("set")) {
      const { endurance } = await import("./endurance");
      await endurance(name, notes, harness);
    } else if (name.startsWith("quad-")) {
      const { shared } = await import("./workspace");
      await shared(name, notes, harness);
    } else if (name.startsWith("duet-flx10-parts-")) {
      const { controllerRoom } = await import("./controller-room-test");
      await controllerRoom(name, notes, harness);
    } else if (name.startsWith("duet-") || name.startsWith("flip-")) {
      const host = name.endsWith("host");
      const split = name.includes("-room-");
      const firstRecorder = name.startsWith("flip-") ? "friend" : "host";
      const snapButtons = name.includes("-beat-");
      notes.snapButtons = snapButtons;
      const me = host ? 0 : 1;
      const flx = name.includes("-flx10-");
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
      const playButton = () => (flx ? midi(...button(11)) : click("play" + me));
      const list = await lib();
      if (split) {
        notes.local = list.demos;
        check(
          list.songs.length === 2 && list.demos.length === 2,
          "disjoint local library",
        );
      }
      if (host) {
        if (split) {
          await send("room", { ip: "127.0.0.1", name: "Host" });
          await until(
            "room clock",
            (s) => s.room?.online && s.room.role === "dj-1",
          );
        } else await send("host", { ip: "127.0.0.1" });
        await send("qa_invite");
      } else {
        await wait(
          () =>
            send("qa_join")
              .then(() => true)
              .catch(() => false),
          "private invitation",
          22000,
        );
      }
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
        (s) =>
          s.view.board.decks[1].low === 0 && s.view.board.decks[1].fader === 0,
      );
      check(loaded.view.phones.cue[1] === !host, "nonlocal cue");
      check(Math.abs(loaded.wait! - 16) < 0.001, "wrong countdown");
      if (snapButtons) {
        await click("viewPrefs");
        await click("pref-quantize");
        await click("doneView");
        await click("quant" + me);
        check(
          document
            .querySelector(selector("quant" + me))
            ?.getAttribute("aria-pressed") === "true",
          "quantize off",
        );
      }
      const early = firstRecorder === (host ? "host" : "friend");
      if (!early) await sleep(700);
      const take = await send<string>("start", { replay: true, wav: true });
      notes.recorderStarted = Date.now();
      notes.take = take;
      await sleep(early ? 1900 : 1200);
      if (host) await playButton();
      await until("A on air", (s) => s.view.board.decks[0].playing);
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
          const lead =
            (snapButtons ? s.room.lead_ms / 2 + 5 : s.room.lead_ms) +
            (host ? 0 : 0.5 * s.room.rtt_ms);
          // Use the same manual tap window as the countdown. Press in
          // the preceding beat when the optional grid button is lit.
          const readback = (received - sent) / 2;
          const left =
            (goal - p) / 48 - lead - readback - (snapButtons ? 215 : 0);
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
      } else {
        if (flx) await midi(...fader(19, 16383), ...fader(15, 8192));
        else {
          key("m");
          key("x");
        }
        await bar(40);
        if (flx) await midi(...fader(19, 0));
        else key("m");
        await bar(44);
        if (flx) await midi(...fader(19, 16383));
        else key("m");
        await bar(48);
        await playButton();
      }
      await bar(50);
      if (host) await playButton();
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
    } else if (name === "host" || name === "friend") {
      const host = name === "host";
      const list = await lib();
      const select = async (side: Side, n: number) => {
        const t = list.songs.find(
          (t) =>
            t.title ===
            [
              "Glass Orchard",
              "Daybreak Wire",
              "Thread the Rain",
              "Apricot Static",
            ][n],
        )!;
        await send("control", {
          change: { op: "select", side, id: t.id, marks: t.marks },
        });
      };
      if (host) {
        await send("host", { ip: "127.0.0.1" });
        await send("qa_invite");
      } else {
        await wait(
          () =>
            send("qa_join")
              .then(() => true)
              .catch(() => false),
          "loopback invite",
        );
      }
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
      const rolling = await until(
        "A live",
        (s) => s.view.board.decks[0].playing,
      );
      const faults: Record<string, number> = {};
      const mark = (what: string, s: Snapshot) => {
        faults[what] = s.view.at - rolling.view.at;
      };
      notes.faultFramesFromFirstObservedPlay = faults;
      if (!host) {
        await click("cue1");
        await select(1, 1);
      }
      const rejected = await until(
        "wrong edit",
        (s) =>
          s.room?.message.includes("exact edit") &&
          !s.view.board.decks[1].length,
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
          (s) =>
            s.view.board.decks[1].rev === 3 && !s.view.board.decks[1].length,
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
      const bReady = await until(
        "B ready",
        (s) => s.view.board.decks[1].length,
      );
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
      check(
        checkB.view.phones.cue[1] === !host,
        "private cue crossed the link",
      );
      if (!host) {
        await sleep(370);
        await live(1, "fader", 1);
        await send("qa_duplicate");
      }
      const started = await until(
        "B starts",
        (s) => s.view.board.decks[1].playing,
      );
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
            d.playing &&
            d.pos > started.view.board.decks[i].pos &&
            d.starts === 1,
        ),
        "continuity failed",
      );
      await sleep(400);
    } else if (name === "controls") {
      const list = await lib();
      const dom = (q: string) => document.querySelector<HTMLInputElement>(q)!;
      const search = dom('input[aria-label="Search"]');
      const amount = () => Number(dom('[data-pane="0"] .rowCount').textContent);
      await click("output-master");
      const audioDialog = dom("#master-panel").closest("dialog");
      check(
        audioDialog?.open &&
          audioDialog.querySelectorAll(".audioTabs [role=tab]").length === 4,
        "shared audio tabs",
      );
      for (const tab of ["phones", "devices", "obs", "master"]) {
        await click(
          tab === "phones" || tab === "master" ? "bus-" + tab : tab + "-tab",
        );
        check(
          audioDialog.querySelector("#" + tab + "-panel")?.checkVisibility(),
          "audio panel " + tab,
        );
      }
      await click("bus-close");
      notes.audioTabs = true;
      input(search, "selecta lab");
      await wait(() => amount() === 4, "artist filter");
      input(search, "orchard");
      await wait(() => amount() === 1, "title filter");
      const range = () =>
        document.querySelector<HTMLSelectElement>(
          '[data-pane="0"] select[aria-label="BPM tolerance"]',
        );
      const chooseRange = (value: string) => {
        const el = range()!;
        el.value = value;
        el.dispatchEvent(new Event("change", { bubbles: true }));
      };
      check(!range(), "range displayed before BPM");
      input(dom('input[aria-label="Target BPM"]'), "170");
      await wait(() => range()?.value === "6", "default tempo tolerance");
      chooseRange("2");
      await wait(() => amount() === 0, "tempo outside tolerance");
      chooseRange("3");
      await wait(() => amount() === 1, "tempo inside tolerance");
      input(dom('input[aria-label="Target BPM"]'), "");
      await wait(() => !range(), "range hides again");
      input(dom('input[aria-label="Target BPM"]'), "170");
      await wait(() => range()?.value === "3", "per-pane range retained");
      chooseRange("custom");
      const custom = await wait(
        () => dom('input[aria-label="Pane tolerance"]'),
        "custom tempo range",
      );
      input(custom, "2.25");
      await click("applyFilters");
      await wait(
        () => amount() === 0 && range()?.value === "2.25",
        "fractional tolerance",
      );
      notes.tempoRange = range()?.title;
      input(search, "");
      input(dom('input[aria-label="Target BPM"]'), "");
      await click("demo");
      await until("initial pair", (s) => ab(s).every((d) => d.length));
      await click("edit0");
      input(dom('input[name="title"]'), "Daybreak Wire");
      input(dom('input[name="key"]'), "Am");
      input(dom('input[name="grid"]'), "0.02");
      await click("saveEdit");
      await until(
        "manual grid",
        (s) => s.view.board.decks[0].marks.grid === 960,
      );
      const keyFilter = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Key"]',
      )!;
      keyFilter.click();
      const picker = keyFilter.parentElement!.querySelector(".keyPicker")!;
      await wait(
        () => picker.querySelectorAll(".keyGrid button").length === 12,
        "key pairs",
      );
      const pair = picker.querySelector<HTMLButtonElement>(
        '[data-key="8A/11B"]',
      )!;
      check(
        pair.checkVisibility() && picker.scrollWidth <= picker.clientWidth,
        "paired key layout",
      );
      pair.click();
      await wait(
        () =>
          keyFilter.value === "8A/11B" &&
          amount() ===
            list.songs.filter(
              (t) =>
                ["Am", "8A", "A", "11B"].includes(t.key) ||
                t.id === list.demos[0],
            ).length,
        "paired key results",
      );
      keyFilter.click();
      picker.querySelector<HTMLButtonElement>('[data-mode="1"]')!.click();
      await wait(
        () => picker.querySelector('[data-key="8A"]'),
        "minor key option",
      );
      picker.querySelector<HTMLButtonElement>('[data-key="8A"]')!.click();
      const minor = list.songs.filter(
        (t) => t.key === "Am" || t.id === list.demos[0],
      );
      await wait(
        () =>
          amount() === minor.length &&
          minor.every((t) =>
            dom('[data-pane="0"] .song[data-track="' + t.id + '"]'),
          ),
        "key filter",
      );
      notes.minorMatches = minor.length;
      keyFilter.click();
      picker.querySelector<HTMLButtonElement>('[data-key=""]')!.click();
      await wait(() => amount() === list.songs.length, "reset filters");
      await click("demo");
      const reloaded = await until("reload by exact hash", (s) =>
        ab(s).every((d) => d.rev === 2 && d.length),
      );
      check(
        ab(reloaded).every((d, i) => d.id === list.demos[i]),
        "wrong same-title edit",
      );
      notes.reloaded = ab(reloaded).map((d) => d.id);
      key("w");
      const jump = await until(
        "eight bars",
        (s) => s.view.board.decks[0].pos > 500000,
      );
      check(Math.abs(jump.wait! - 8) < 0.01, "jump did not recalculate");
      key("q");
      await until(
        "loop stops countdown",
        (s) => s.view.board.decks[0].loop_out > 0 && s.wait === null,
      );
      key("q");
      await until(
        "countdown restored",
        (s) => s.view.board.decks[0].loop_out === 0 && s.wait != null,
      );
      await live(0, "nudge", 0.04);
      await until(
        "nudge",
        (s) => s.view.board.decks[0].pos > jump.view.board.decks[0].pos + 500,
      );
      await live(0, "pitch", 5);
      await click("sync1");
      await click("lock1");
      await live(1, "range", 10);
      await live(1, "pitch", -7.5);
      await live(1, "range", 6);
      await until(
        "parked pitch",
        (s) => s.view.board.decks[1].pitch === -6 && s.view.board.decks[1].lock,
      );
      await wait(
        () =>
          Array.from(document.querySelectorAll(".tempo strong")).filter(
            (t) => t.textContent === "182.7",
          ).length === 2,
        "shared tempo",
      );
      notes.synced = Array.from(document.querySelectorAll(".tempo strong")).map(
        (t) => t.textContent,
      );
      key("j");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
      const hold = await until(
        "cue preview",
        (s) =>
          s.view.board.decks[1].holding &&
          s.view.board.decks[1].pos > s.view.board.decks[1].marks.cue,
      );
      window.dispatchEvent(new KeyboardEvent("keyup", { key: "k" }));
      await until(
        "cue return",
        (s) =>
          !s.view.board.decks[1].playing &&
          s.view.board.decks[1].pos === hold.view.board.decks[1].marks.cue,
      );
      await click("play0");
      const playing = await until("live", (s) => s.view.board.decks[0].playing);
      const actions = await rowMenu(dom(".song"));
      dom('[data-load="0"]').click();
      await wait(
        () => !actions.open && dom('[data-id="replace-live-0"]'),
        "confirm live replacement",
      );
      dom('[aria-label="Cancel load"]').click();
      await until(
        "original playing after cancel",
        (s) =>
          s.view.board.decks[0].playing &&
          s.view.board.decks[0].id === playing.view.board.decks[0].id,
      );
      await live(0, "seek", playing.view.board.decks[0].length - 2400);
      await until(
        "stopped at end",
        (s) =>
          !s.view.board.decks[0].playing &&
          s.view.board.decks[0].pos === playing.view.board.decks[0].length,
      );
      await send("start", { replay: false, wav: true });
      await live(0, "seek", 0);
      await click("play0");
      await sleep(520);
      await click("play0");
      await send("stop");
      const audio = await wait(
        async () => (await takes()).find((t) => t.name !== "example"),
        "audio only saved",
      );
      check(audio.info.wav && !audio.info.replay, "audio-only setting");
      notes.audioOnly = audio.name;
      notes.checked = [
        "artist, title, BPM and key filters",
        "grid anchor",
        "duplicate title",
        "8 bar jump, loop, countdown, nudge",
        "parked pitch and range",
        "key lock",
        "hold Cue, release, end stop",
        "live deck protection",
        "WAV without replay",
      ];
    } else if (name === "response") {
      await click("demo");
      const pair = await until("two warm edits", (s) =>
        ab(s).every((d) => d.length),
      );
      const cue = pair.view.board.decks[1].marks.cue;
      await click("cue1");
      await until(
        "only headphones",
        (s) => s.view.phones.cue[1] && s.view.board.decks[1].fader === 0,
      );
      const times: number[] = [],
        toRust: number[] = [],
        toMix: number[] = [];
      // Clock offset bounds use all the IPC round trips, including the warm-ups.
      // Neither timer starts when the only thing left to do is render the block.
      const probes: { sent: number; arm: number; click: number }[] = [];
      let value: number[] = [];
      for (let j = -5; j < 100; j++) {
        const at = await until("back at cue", (s) => {
          const d = s.view.board.decks[1];
          return d.pos === cue && !d.playing && d.starts === j + 5;
        });
        const play = await wait(() => {
          const el = document.querySelector<HTMLButtonElement>(
            selector("play1"),
          );
          return el?.matches(":enabled") && el.textContent?.includes("Play")
            ? el
            : null;
        }, "B Play button");
        // Arm time includes an extra IPC return to the UI, before the synthetic click.
        const sent = performance.now();
        const arm = await send<number>("qa_arm");
        const click = performance.now();
        play.dispatchEvent(
          new PointerEvent("pointerdown", {
            button: 0,
            isPrimary: true,
            pointerType: "mouse",
            bubbles: true,
          }),
        );
        probes.push({ sent, arm, click });
        const [elapsed, sample, received] = await wait(
          () => send<[number, number[], number] | null>("qa_read"),
          "rendered first sample",
          2000,
        );
        if (j === -5) value = sample;
        check(
          value[1] > 0.005 && value[0] === sample[0] && value[1] === sample[1],
          "lost first kick",
        );
        // Release must leave playback running, even when the label has changed.
        play.dispatchEvent(
          new PointerEvent("pointerup", {
            button: 0,
            isPrimary: true,
            pointerType: "mouse",
            bubbles: true,
          }),
        );
        play.dispatchEvent(
          new MouseEvent("click", { detail: 1, bubbles: true }),
        );
        check(received > 0 && received <= elapsed, "missing press timestamp");
        if (j >= 0) {
          times.push(elapsed);
          toRust.push(received);
          toMix.push(elapsed - received);
        }
        await live(1, "pause");
        await live(1, "seek", cue);
        await until(
          "one start",
          (s) =>
            s.view.board.decks[1].starts ===
              at.view.board.decks[1].starts + 1 &&
            !s.view.board.decks[1].playing,
        );
      }
      notes.method =
        "Silent 5 ms virtual output. Time from an IPC arm immediately before the synthetic mouse-down on Play through the first nonzero cue block. Includes arm return to the UI. Five warm-ups excluded. No WASAPI, MIDI hardware or acoustic path.";
      // The arm instant on the Rust clock must fall between the two JS
      // timestamps. Intersect those intervals and allow 0.5 ms at each end
      // for timer rounding. Also keep the original single-clock upper bound.
      const minOffset = Math.max(...probes.map((p) => p.arm - p.click)) - 0.5;
      const maxOffset = Math.min(...probes.map((p) => p.arm - p.sent)) + 0.5;
      check(maxOffset >= minOffset, "Clock observations disagree");
      const upper = probes
        .slice(5)
        .map((p, i) =>
          Math.min(times[i], p.arm + times[i] - p.click - minOffset),
        );
      const lower = probes
        .slice(5)
        .map((p, i) =>
          Math.max(toMix[i], p.arm + times[i] - p.click - maxOffset),
        );
      check(
        upper.every((v, i) => v >= lower[i] - 1e-4),
        "Inconsistent click timing",
      );
      notes.virtualPointer = {
        probes,
        minOffset,
        maxOffset,
        upper,
        lower,
        under20: upper.filter((ms) => ms <= 20).length,
        worstUpper: Math.max(...upper),
      };
      notes.milliseconds = times;
      notes.armThroughInput = toRust;
      notes.inputThroughMix = toMix;
      notes.within20 = times.filter((t) => t <= 20).length;
      notes.worst = Math.max(...times);
      notes.firstSample = value;
      notes.peakMaster = 0;
    } else if (name === "preview" || name === "probe") {
      await click("demo");
      await until("pair loaded", (s) => ab(s).every((d) => d.length));
      if (name === "preview") {
        const list = await lib();
        for (const i of [2, 3] as const) {
          await loadRow(i, list.demos[i]);
        }
        await until("all four loaded", (s) =>
          s.view.board.decks.every(
            (d, i) => d.length && d.id === list.demos[i],
          ),
        );
        await live(0, "seek", 1955000);
        await live(1, "seek", 1955000);
        await live(2, "seek", 1030450);
        await live(1, "fader", 0.83);
        await live(0, "low", 0.16);
        await live(1, "high", 0.78);
        await click("play0");
        await click("play1");
        await click("cue2");
        await click("play2");
        notes.boxes = layoutCheck();
      }
      await sleep(1200);
      notes.loaded = await snap();
      await report({ ...notes, ready: true });
      await sleep(4700);
    } else if (name === "fresh") {
      check(
        (await takes()).filter((t) => t.name !== "example").length === 0,
        "profile not empty",
      );
      await click("import");
      const list = await wait(async () => {
        const l = await lib();
        return l.songs.filter((t) => t.path.toLowerCase().includes("input"))
          .length >= 3
          ? l
          : null;
      }, "folder scan");
      const extra = list.songs.filter((x) =>
        x.path.toLowerCase().includes("input"),
      );
      check(extra.length === 3, "WAV, MP3 and FLAC");
      check(
        extra.filter(
          (x) =>
            x.tagged &&
            x.marks.bpm === 174 &&
            x.key === "Dm" &&
            x.artist === "Rain study",
        ).length === 2,
        "ID3 or FLAC tags missing",
      );
      notes.imported = extra.map((x) => [
        x.id,
        x.title,
        x.artist,
        x.key,
        x.marks.bpm,
      ]);
      const search = document.querySelector<HTMLInputElement>(
        'input[aria-label="Search"]',
      )!;
      for (const t of extra) {
        input(search, t.title);
        const row = await wait(
          () =>
            Array.from(document.querySelectorAll<HTMLDivElement>(".song")).find(
              (e) => e.title.includes(t.id),
            ),
          "search " + t.title,
        );
        await loadRow(0, row.dataset.track!, '[data-pane="0"] ');
        await until(
          "decoded " + t.title,
          (s) =>
            s.view.board.decks[0].id === t.id &&
            s.view.board.decks[0].length > 0,
        );
      }
      // Both gestures run in one task. The WebView cannot paint a new
      // revision in between, even on a machine with an empty decode cache.
      input(search, extra[0].title);
      await wait(
        () =>
          document.querySelector(
            '[data-pane="0"] .song[data-track="' + extra[0].id + '"]',
          ),
        "replacement row",
      );
      const demo = await wait(
        () =>
          document.querySelector<HTMLButtonElement>(
            selector("demo") + ":enabled",
          ),
        "demo pair available",
      );
      const previous = (await snap()).view.board.decks[0].rev;
      key("1");
      demo.click();
      input(search, "");
      const pair = await until("pair ready", (s) =>
        ab(s).every((d, i) => d.length && d.id === list.demos[i]),
      );
      const last = pair.view.board.decks[0].rev;
      check(
        last === previous + 2 && ab(pair).every((d) => !d.starts && !d.playing),
        "two rapid choices must end paused on the demo edits",
      );
      notes.quickLoads = {
        previous,
        last,
        selected: pair.view.board.decks[0].id,
      };
      check(Math.abs(pair.wait! - 16) < 0.001, "16 bar countdown");
      notes.pair = ab(pair).map((d) => d.id);
      await click("edit0");
      input(
        document.querySelector<HTMLInputElement>('input[name="key"]')!,
        "Dm test",
      );
      input(
        document.querySelector<HTMLInputElement>('input[name="cue"]')!,
        "0.125",
      );
      await click("saveEdit");
      await until(
        "cue update",
        (s) => s.view.board.decks[0].marks.cue === 6000,
      );
      await click("link");
      await wait(async () => (await lib()).links.length === 1, "saved link");
      await click("recording-settings");
      for (const k of ["wav", "replay"]) {
        check(
          document.querySelector<HTMLInputElement>(selector(k))?.checked,
          "By default Record should save both outputs",
        );
      }
      await click("wav");
      await click("recording-done");
      check(!(await snap()).record, "Recording settings started a capture");
      await click("record");
      await until("replay only", (s) => s.record?.[1] && !s.record?.[2]);
      await click("cue1");
      key("a");
      await until("keyboard A", (s) => s.view.board.decks[0].playing);
      await click("play1");
      await until("B holdout", (s) => s.view.board.decks[1].playing);
      await sleep(900);
      const before = await snap();
      notes.lowBox = area('[data-signal="0.low"] .rotor');
      notes.faderBox = area('[data-signal="1.fader"] .railBase');
      notes.before = {
        at: before.view.at,
        capture: before.record?.[0],
        a: out(0, 1),
        b: out(1, 4),
      };
      check(out(1, 4) === "0%", "B must be closed");
      await send("qa_stall");
      const d = before.view.board.decks[1];
      const a = before.view.board.decks[0];
      // Both IPC messages leave the webview before a deliberately long main-thread stall.
      const messages = [
        send("control", {
          change: { side: 1, id: d.id, rev: d.rev, op: "fader", value: 1 },
        }),
        send("control", {
          change: { side: 0, id: a.id, rev: a.rev, op: "low", value: 0 },
        }),
      ];
      const begin = performance.now();
      while (performance.now() - begin < 820) {
        Math.sin(performance.now());
      }
      notes.frozen = {
        duration: performance.now() - begin,
        a: out(0, 1),
        b: out(1, 4),
      };
      await Promise.all(messages);
      await wait(
        () => out(0, 1) === "KILL" && out(1, 4) === "100%",
        "new actual controls",
      );
      const after = await snap();
      notes.after = {
        at: after.view.at,
        capture: after.record?.[0],
        a: out(0, 1),
        b: out(1, 4),
      };
      check(after.view.at - before.view.at > 37000, "audio clock stalled");
      await sleep(1050);
      await live(1, "fader", 0);
      await sleep(800);
      await live(1, "fader", 1);
      await sleep(970);
      await click("play1");
      await click("play0");
      await click("capture");
      await until("stopped", (s) => !s.record);
      const saved = await wait(
        async () => (await takes()).find((t) => t.name !== "example"),
        "saved take",
      );
      check(!saved.info.wav && saved.info.replay, "record switches");
      notes.saved = saved;
    } else if (name === "resume") {
      const saved = (await takes()).find((t) => t.name !== "example")!;
      check(saved, "previous take missing");
      const l = await lib();
      check(
        l.songs.some(
          (t: Song) => t.key === "Dm test" && t.marks.cue === 6000,
        ) && l.links.length === 1,
        "persistent grid and pair",
      );
      await click("takes");
      await click("open-" + saved.name);
      await until("review", (s) => s.review);
      await click("entry0");
      const first = await until(
        "delayed screen",
        (s) =>
          s.review?.inspect.sound.decks[1].fader === 1 &&
          s.view.board.decks[1].fader === 0,
      );
      notes.first = {
        at: first.review?.cursor,
        audible: first.review?.inspect.sound.decks[1].fader,
        shown: first.view.board.decks[1].fader,
      };
      check(out(1, 4) === "0%", "display should still show the down fader");
      let blocked = false;
      try {
        await live(0, "play");
      } catch {
        blocked = true;
      }
      check(blocked, "review leaked control");
      await click("favorite");
      await click("listen");
      await sleep(1000);
      await click("listen");
      await until(
        "display caught up",
        (s) => s.review && s.view.board.decks[1].fader === 1,
      );
      await click("entry1");
      const second = await snap();
      notes.second = second.review?.cursor;
      check(second.review!.cursor > first.review!.cursor, "entries merged");
      notes.export = await send("export");
      await click("retry");
      const retry = await until(
        "fresh offline take",
        (s) =>
          s.room?.role === "solo" &&
          s.record &&
          s.view.board.decks[0].pos === 6000,
      );
      check(
        retry.view.board.decks[1].id !== blank &&
          !retry.view.board.decks[1].playing,
        "retry started a deck",
      );
      await click("play0");
      await sleep(520);
      await click("play0");
      await click("capture");
      const rows = await wait(async () => {
        const list = (await takes()).filter((t) => t.name !== "example");
        return list.length === 2 ? list : null;
      }, "two takes");
      check(
        rows.some((t) => t.name === saved.name && t.favorite != null),
        "favorite missing",
      );
      notes.saved = rows;
      notes.retry = retry.view.board.decks.map((d) => [d.id, d.pos]);
      if ((await takes()).some((t) => t.name === "example")) {
        await click("takes");
        await click("open-example");
        await click("entry1");
        const ex = await until(
          "example entry",
          (s) => s.review?.cursor === 2913103,
        );
        check(ex.review!.inspect.sound.decks[0].low === 0, "bass swap");
        await sleep(800);
        notes.example = ex.review?.cursor;
        notes.exampleExport = await send("export");
        await sleep(2200);
      }
    }
    await report({ ...notes, ok: true });
  } catch (e) {
    await report({
      ...notes,
      ok: false,
      error: String(e),
      text: document.body.innerText.slice(0, 2500),
    });
  } finally {
    await sleep(400);
    await send("qa_exit");
  }
}
