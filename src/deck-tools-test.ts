import { readMeter } from "./meters-test";
import { bpm, HZ, send } from "./api";
import type { harness } from "./trial";
import { metrics } from "./display-test";
import { shiftGrid } from "./editor-time";
import { division } from "./wave-envelope";
import { appAction } from "./agent-app";
function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw Error(label);
}
const find = (q: string) => {
  const el = document.querySelector<HTMLElement>(q);
  check(el, "Missing element " + q);
  return el;
};
const id = (name: string) => find('[data-id="' + name + '"]');
const key = (el: Element, k: string) =>
  el.dispatchEvent(
    new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }),
  );
function choose(name: string, v: string) {
  const el = id(name) as HTMLSelectElement;
  el.value = v;
  el.dispatchEvent(new Event("change", { bubbles: true }));
}
export async function deckTools(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { snap, until, click, live, wait, sleep } = h;
  const photo = async (phase: string) => {
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      "capture " + phase,
      20000,
    );
  };
  const screen = async (width: number, height: number, scale: number) => {
    await send("qa_screen", { width, height, scale });
    await sleep(270);
  };
  const position = async (mode: string) => {
    await click("viewPrefs");
    await click("options-Decks");
    choose("mark-position", mode);
    await click("doneView");
    const expected = mode === "time" ? ".timingLine" : ".instruments";
    check(
      document.querySelectorAll(expected + " .markPads").length === 4,
      "jump placement " + mode,
    );
    check(
      JSON.parse(localStorage.getItem("selecta-desktop.desk.2") || "{}").pages
        .stack.markPosition === mode,
      "placement was not saved",
    );
  };
  const cases: Record<string, unknown> = {};
  notes.cases = cases;
  const measure = async (name: string, capture = true) => {
    await sleep(136);
    cases[name] = metrics();
    if (capture) await photo(name);
  };
  const deck = async () => (await snap()).view.board.decks[1];
  const demo = await h.lib();
  await screen(1920, 1080, 1.25);
  check(
    id("sync1").matches(":disabled") && !document.querySelector(".markPads"),
    "empty deck jumps or sync",
  );
  await photo("empty");
  await click("demo");
  for (const i of [2, 3] as const) await h.loadRow(i, demo.demos[i]);
  await until("all four edits", (s) =>
    s.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.length && d.id === demo.demos[i]),
  );
  for (let i = 0; i < 4; i++) {
    const tabs = Array.from(
      document.querySelectorAll('[data-id^="mode-' + i + '-"]'),
    ).map((el) => el.getBoundingClientRect().width);
    check(
      tabs.length === 4 &&
        Math.min(...tabs) > 0 &&
        Math.max(...tabs) - Math.min(...tabs) < 1,
      "Pad tab widths on deck " + (i + 1) + ": " + tabs,
    );
    const eject = document.querySelector('[data-id="eject' + i + '"]');
    check(
      !!eject && eject.getBoundingClientRect().width >= 22,
      "Eject target on deck " + (i + 1),
    );
  }
  const resetParts = (side: number) =>
    document.querySelector('[data-id="restore-parts-' + side + '"]:enabled');
  const drumsX = () =>
    document.querySelector('[data-id="part-0-1"]')!.getBoundingClientRect().x;
  const initialX = drumsX();
  check(!resetParts(0) && !resetParts(1), "unnecessary stem reset");
  await click("part-0-1");
  await until("drums off", (s) => s.view.board.decks[0].parts === 6);
  await wait(() => !!resetParts(0), "show restore after first mute");
  check(drumsX() === initialX, "restore must not move the stem buttons");
  await click("part-0-4");
  await until("two parts muted", (s) => s.view.board.decks[0].parts === 2);
  check(!resetParts(1), "unrelated deck must not show restore");
  await photo("muted-parts");
  await click("restore-parts-0");
  await until("all parts on", (s) => (s.view.board.decks[0].parts ?? 7) === 7);
  await wait(() => !resetParts(0), "hide restore after use");
  const memories = async (track: string) =>
    (await h.lib()).catalog?.local[track]?.cues.filter((c) => c.slot == null) ??
    [];
  const paused = (await snap()).view.board.decks[3];
  const original = await memories(paused.id);
  await click("memory-add3");
  await click("memory-add3");
  const added = await memories(paused.id);
  const saved = added.find((cue) => original.every((o) => o.key !== cue.key));
  const width = (HZ * 60) / paused.marks.bpm;
  const aligned =
    paused.marks.grid +
    Math.round((paused.pos - paused.marks.grid) / width) * width;
  const unchanged = (await snap()).view.board.decks[3];
  check(
    added.length === original.length + 1 &&
      saved?.at === Math.round(aligned) &&
      paused.pos === unchanged.pos &&
      paused.marks.cue === unchanged.marks.cue &&
      !unchanged.playing,
    "nearest beat, repeat press or transport changed",
  );
  notes.pausedMemory = saved.at;
  for (const bpm of [120, 174, 176.5]) {
    const beat = (60 * HZ) / bpm;
    for (let offset = 0; offset < 16; offset++) {
      for (const at of [0, HZ * 32 - 1]) {
        const delta = at ? 240 : -240;
        const origin = {
          grid: at,
          bar_offset: offset % 4,
          phrase_offset: Math.floor(offset / 4),
        };
        const moved = shiftGrid(origin, delta, beat, HZ * 32);
        check(moved && Math.abs(moved.wraps) === 1, "roll downbeat");
        for (let n = -66; n < 66; n++) {
          const j = n - 4 * moved.wraps;
          check(
            Math.abs(moved.grid + j * beat - (origin.grid + n * beat + delta)) <
              1e-6 &&
              division(j, moved.bar_offset, moved.phrase_offset) ===
                division(n, origin.bar_offset, origin.phrase_offset),
            "bar and phrase alignment",
          );
        }
      }
    }
  }
  // The bar and phrase buttons are part of phrase lineup, which starts off.
  const phrases = (on: boolean) =>
    appAction({ route: "prefs", input: { set: { "view.phrases": on } } });
  await phrases(true);
  await click("edit3");
  await click("editor-fields");
  const start = find('input[name="grid"]') as HTMLInputElement;
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!.call(start, "0");
  start.dispatchEvent(new Event("input", { bubbles: true }));
  await sleep(55);
  await click("editor-fields");
  await click("bar_offset-0");
  await click("phrase_offset-0");
  await click("grid-earlier");
  check(
    id("bar_offset-3").ariaPressed === "true" &&
      id("phrase_offset-3").ariaPressed === "true",
    "wrapped phrase buttons",
  );
  await click("grid-later");
  check(
    id("bar_offset-0").ariaPressed === "true" &&
      id("phrase_offset-0").ariaPressed === "true",
    "grid nudge undo",
  );
  await click("grid-earlier");
  id("grid-later").dispatchEvent(
    new MouseEvent("click", { bubbles: true, shiftKey: true }),
  );
  await sleep(70);
  await photo("grid-nudge");
  await click("saveEdit");
  const shifted = (
    await until(
      "save adjusted grid",
      (s) => s.view.board.decks[3].marks.phrase_offset === 3,
    )
  ).view.board.decks[3];
  check(
    Math.abs(shifted.marks.grid - (width * 4 - 0.004 * HZ)) <= 0.51 &&
      shifted.marks.bar_offset === 3 &&
      shifted.marks.bpm === paused.marks.bpm &&
      shifted.marks.cue === paused.marks.cue &&
      shifted.marks.drop === paused.marks.drop &&
      shifted.pos === paused.pos &&
      (await memories(paused.id)).some(
        (c) => c.key === saved.key && c.at === saved.at,
      ),
    "grid position or unrelated cue/tempo/playback changed",
  );
  await phrases(false);
  notes.nudgeGrid = { ...shifted.marks, cases: 96, earlierMs: 4 };
  // The arrows step through saved cues, so save the detected drop first.
  const { cue: from, drop: to } = (await deck()).marks;
  await live(1, "seek", to);
  await until("at the drop", (s) => s.view.board.decks[1].pos === to);
  await click("memory-add1");
  await live(1, "seek", from);
  await until("back at the cue", (s) => s.view.board.decks[1].pos === from);
  await click("memory-next1");
  const drop = await deck();
  check(!drop.playing && drop.pos === drop.marks.drop, "drop shortcut");
  check(
    !document.querySelector("[data-id^=nudge-]") &&
      document.querySelectorAll(".helpers .tempoMaster").length === 4,
    "tempo panel",
  );
  key(document.body, "b");
  await until("nudge back by key", (s) => s.view.board.decks[1].pos < drop.pos);
  const back = await deck(),
    delta = drop.pos - back.pos;
  check(
    Math.abs(delta - (0.04 * 60 * HZ) / drop.marks.bpm) < 1e-4 &&
      back.pitch === drop.pitch,
    "nudge back",
  );
  key(document.body, "n");
  await until(
    "nudge ahead by key",
    (s) => s.view.board.decks[1].pos >= drop.pos - 1e-4,
  );
  check(Math.abs((await deck()).pos - drop.pos) < 1e-4, "nudge ahead");
  await click("memory-prev1");
  const cue = await deck();
  check(
    cue.pos === cue.marks.cue &&
      !cue.playing &&
      cue.starts === 0 &&
      cue.pos !== drop.pos,
    "cue shortcut",
  );
  notes.positions = {
    cue: cue.pos,
    drop: drop.pos,
    nudgeFrames: delta,
    starts: cue.starts,
  };
  await live(2, "pitch", 3);
  await click("play0");
  await click("play2");
  await click("lock1");
  check((await deck()).lock !== cue.lock, "Key Lock press");
  await click("lock1");
  check((await deck()).lock === cue.lock, "Key Lock release");
  check(
    !id("sync1").title && !id("source1").title && !id("memory-next1").title,
    "native title over styled help",
  );
  id("source1").focus();
  key(id("source1"), "ArrowDown");
  await wait(
    () =>
      document.activeElement ===
      document.querySelector('[data-id="follow1-0"]'),
    "source focus",
  );
  key(id("follow1-0"), "ArrowDown");
  check(document.activeElement === id("follow1-2"), "next source by arrow");
  key(id("follow1-2"), "Escape");
  await sleep(100);
  check(
    document.activeElement === id("source1") &&
      !document.querySelector(".tempoMenu"),
    "return from source menu",
  );
  await click("source1");
  const options = Array.from(
    document.querySelectorAll(".tempoMenu [role=menuitemradio]"),
    (el) => el.textContent,
  );
  check(
    options.length === 3 &&
      [0, 2, 3].every(
        (i, j) =>
          options[j]?.includes(
            demo.songs.find((t) => t.id === demo.demos[i])!.title,
          ) && options[j]?.includes(" BPM"),
      ),
    "source menu details",
  );
  notes.sources = options;
  await photo("source");
  await click("follow1-2");
  check(
    !(await deck()).sync &&
      id("sync1").querySelector(".toDeck")?.textContent === "3",
    "choosing a deck enabled sync",
  );
  await click("sync1");
  const linked = await until("sync on", (s) => s.view.board.decks[1].sync);
  check(
    linked.view.board.decks[1].leader === 2 && id("sync2").matches(":disabled"),
    "source and chain",
  );
  await live(1, "range", 10);
  await live(1, "pitch", 7);
  await live(1, "range", 6);
  const narrowed = (
    await until("parked fader", (s) => s.view.board.decks[1].range === 6)
  ).view.board;
  check(
    bpm(narrowed, 1) === bpm(linked.view.board, 2) &&
      bpm(narrowed, 2) === bpm(narrowed, 1),
    "follower moved shared tempo",
  );
  await click("source1");
  await click("follow1-0");
  const switched = await deck();
  check(
    switched.sync &&
      switched.leader === 0 &&
      !switched.playing &&
      switched.pos === cue.pos &&
      switched.starts === 0,
    "changing source moved a paused cue",
  );
  notes.sync = {
    chosen: linked.view.board.decks[1].leader,
    leaderBpm: bpm(narrowed, 2),
    bpmAfter: bpm(narrowed, 1),
    switched: switched.leader,
    starts: switched.starts,
  };
  await click("sync1");
  check(!(await deck()).sync, "turn off sync");
  await live(1, "pitch", 0);
  await live(1, "range", 10);
  await click("sync1");
  if (!(await deck()).lock) await click("lock1");
  await click("play1");
  await until("play after sync", (s) => s.view.board.decks[1].playing);
  await click("memory-next1");
  // A synced jump can lead into a marked attack by less than one beat.
  // Require the same phase and a single continuous transport across it.
  const jumped = await snap();
  const { decks } = jumped.view.board;
  const interval = (60 * HZ) / decks[1].marks.bpm;
  const diff =
    ((decks[0].pos - decks[0].marks.grid) * decks[0].marks.bpm) / (60 * HZ) -
    (decks[1].pos - decks[1].marks.grid) / interval;
  check(
    decks[1].playing &&
      decks[1].starts === 1 &&
      Math.abs(diff - Math.round(diff)) < 0.00001 &&
      Math.abs(decks[1].pos - decks[1].marks.drop) < interval,
    "jump skipped the target beat",
  );
  const playing = (
    await until("crossed the marked downbeat", (s) => {
      const d = s.view.board.decks[1];
      return d.pos >= d.marks.drop;
    })
  ).view.board.decks[1];
  check(
    playing.pos >= playing.marks.drop &&
      playing.pos < playing.marks.drop + interval &&
      playing.playing &&
      playing.starts === 1,
    "jump interrupted playback",
  );
  await send("phones", { side: 2, op: "cue" });
  await live(2, "fader", 0);
  await wait(
    () => !document.querySelector('[data-id="source0"]'),
    "no tempo picker on a source with followers",
  );
  const syncMaster = id("sync0");
  check(
    syncMaster.getBoundingClientRect().width >=
      syncMaster.parentElement!.clientWidth - 2,
    "full-width master Sync",
  );
  await measure("time");
  id("memory-next1").dispatchEvent(
    new PointerEvent("pointerover", { pointerType: "mouse", bubbles: true }),
  );
  await wait(() => document.querySelector(".deckHint"), "styled help");
  const tip = find(".deckHint"),
    r = tip.getBoundingClientRect();
  check(
    tip.innerText.includes("Next memory cue") &&
      r.top >= find(".stacked").getBoundingClientRect().bottom &&
      r.right <= innerWidth,
    "help covered incoming music",
  );
  notes.hint = tip.innerText;
  await photo("hint");
  id("memory-next1").dispatchEvent(
    new PointerEvent("pointerout", { pointerType: "mouse", bubbles: true }),
  );
  await wait(() => !document.querySelector(".deckHint"), "hide hint");
  await click("source1");
  await click("follow1-2");
  const changed = await deck();
  check(
    changed.sync &&
      changed.leader === 2 &&
      changed.playing &&
      changed.starts === 1,
    "playing source change",
  );
  await click("source1");
  await click("follow1-0");
  const restored = await deck();
  check(
    restored.sync &&
      restored.leader === 0 &&
      restored.playing &&
      restored.starts === 1,
    "restored source while playing",
  );
  notes.liveSwitch = [changed.leader, restored.leader];
  await click("output-master");
  await click("eq-mode-8");
  await wait(
    () => document.querySelector('[data-id="eq-point-3"]'),
    "8-band editor",
  );
  const rangeInput = (name: string, v: string) => {
    const el = id(name);
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  rangeInput("eq-gain", "3");
  await until(
    "master EQ only",
    (s) =>
      s.view.board.output?.eq.points?.[0].gain === 3 &&
      !s.view.phones.eq?.graphic,
  );
  // A new profile starts with both on.
  const bus = (await snap()).view.board.output;
  if (!bus?.multiband) await click("bus-split");
  if (!bus?.upward) await click("bus-upward");
  await until(
    "three band signals",
    (s) => !!s.view.board.output?.upward && s.view.levels.bands?.length === 3,
  );
  await wait(
    () =>
      (document
        .querySelector<SVGPathElement>(".spectrumCurve path[stroke]")
        ?.getBBox().y ?? 100) < 95,
    "live spectrum",
  );
  for (const [control, value] of Object.entries({
    threshold: -4.5,
    ratio: 3,
    attack: 65,
    release: 8.5,
    makeup: -2,
    max: 5,
  })) {
    const max = control === "attack" ? 1000 : control === "release" ? 500 : 0;
    const position = max ? Math.log(value / 0.5) / Math.log(max / 0.5) : value;
    rangeInput("bus-lift-" + control, String(position));
  }
  await until("independent lift settings", (s) => {
    const bus = s.view.board.output;
    return (
      !!bus &&
      bus.lift_threshold === -4.5 &&
      bus.lift_ratio === 3 &&
      bus.lift_attack_ms === 65 &&
      bus.lift_release_ms === 8.5 &&
      bus.lift_makeup === -2 &&
      bus.lift_max === 5 &&
      bus.ratio !== 3 &&
      bus.makeup !== -2
    );
  });
  await sleep(260);
  await photo("sound");
  await click("bus-limiter");
  check(
    (await snap()).view.board.output?.limiter,
    "limiter bypassed before confirmation",
  );
  await click("limiter-cancel");
  check((await snap()).view.board.output?.limiter, "cancelled limiter request");
  await click("bus-limiter");
  await click("limiter-confirm");
  await until("limiter off", (s) => s.view.board.output?.limiter === false);
  await wait(
    () => document.querySelector(".fxRoute.bypass"),
    "limiter bypass visible",
  );
  await click("bus-limiter");
  await until("limiter on", (s) => s.view.board.output?.limiter === true);
  await click("eq-mode-3");
  await click("eq-mode-8");
  check(
    (await snap()).view.board.output?.eq.points?.[0].gain === 3,
    "lost saved graphic EQ",
  );
  await click("bus-phones");
  check(
    id("bus-phones").textContent?.includes("Speakers") &&
      find(".outputPanel > p").textContent?.includes("master"),
    "local EQ must identify speakers and explain master isolation",
  );
  await click("eq-mode-8");
  await wait(
    () => document.querySelector('[data-id="eq-gain"]'),
    "headphone graphic EQ",
  );
  rangeInput("eq-gain", "-4");
  await until(
    "isolated headphone EQ",
    (s) =>
      s.view.phones.eq?.points?.[0].gain === -4 &&
      s.view.board.output?.eq.points?.[0].gain === 3,
  );
  await photo("headphones");
  await click("bus-reset");
  await click("bus-master");
  await click("bus-reset");
  await until(
    "sound controls reset",
    (s) =>
      !s.view.board.output?.eq.graphic &&
      s.view.board.output?.lift_max !== 5 &&
      !s.view.phones.eq?.graphic,
  );
  await click("bus-close");
  notes.sound = {
    masterDb: 3,
    phoneDb: -4,
    independentLift: true,
    confirmedBypass: true,
    split: 3,
    limiterRestored: true,
  };
  await position("pads");
  await measure("pads");
  await screen(1170, 620, 1.25);
  await measure("small-pads");
  await live(1, "loop", 4);
  await wait(
    () => document.querySelector('[data-id="exit-loop1"]'),
    "loop resize controls",
  );
  await measure("small-pads-loop", false);
  await position("time");
  await measure("small-time");
  await screen(3840, 2160, 2);
  await click("menu-View");
  await click("text-settings");
  await click("text-150");
  await click("text-done");
  await measure("large-time");
  await position("pads");
  await measure("large-pads-loop", false);
  await click("exit-loop1");
  await measure("large-pads");
  await click("menu-View");
  await click("text-settings");
  await click("text-reset");
  await click("text-done");
  await screen(1920, 1080, 1.25);
  await click("viewPrefs");
  for (const toggle of ["quantize", "loop", "jump"])
    await click("pref-" + toggle);
  await click("doneView");
  await measure("expanded");
  for (const i of [0, 1, 2, 3] as const) await live(i, "fader", 0);
  const closed = await until("closed faders, live inputs", (s) => {
    const v = s.view.levels;
    return (
      s.view.board.decks.slice(0, 4).every((d) => d.fader === 0) &&
      v.pre_fader?.slice(0, 3).every((x) => x > 0.01) &&
      v.pre_fader[3] === 0 &&
      [v.a, v.b, v.c, v.d, v.master].every((x) => x === 0)
    );
  });
  await sleep(700);
  const bars = await wait(() => {
    const values = Array.from("abcd", (side) => 1 - readMeter(side).fill);
    return values.slice(0, 3).every((n) => n >= 0 && n < 0.98) &&
      values[3] === 1
      ? values
      : null;
  }, "three input meters and a silent deck");
  notes.closedFaders = { levels: closed.view.levels, masks: bars };
  await measure("closed-faders");
  await click("viewPrefs");
  await click("pref-pads");
  await click("doneView");
  await measure("no-bank");
  const captured = [];
  for (const side of [0, 1, 2] as const) {
    const before = (await snap()).view.board.decks[side];
    const prior = await memories(before.id);
    const target = id("memory-add" + side);
    check(
      target.dataset.midi === "abcd"[side] + ".memory",
      "memory MIDI target",
    );
    target.dispatchEvent(
      new PointerEvent("pointerdown", {
        bubbles: true,
        isPrimary: true,
        button: 0,
      }),
    );
    const point = await wait(
      async () =>
        (await memories(before.id)).find((c) =>
          prior.every((old) => c.key !== old.key),
        ),
      "save while playing",
    );
    const after = (await snap()).view.board.decks[side];
    const step = (HZ * 60) / before.marks.bpm;
    const error = (point.at - before.marks.grid) / step;
    check(
      before.playing &&
        after.playing &&
        after.starts === before.starts &&
        after.marks.cue === before.marks.cue &&
        Math.abs(error - Math.round(error)) * step <= 0.501 &&
        point.at >= before.pos - step / 2 - 1 &&
        point.at <= after.pos + step / 2 + 1,
      "live memory grid or playback",
    );
    captured.push(point.at);
  }
  notes.liveMemories = captured;
  await click("viewPrefs");
  await click("pref-marks");
  await click("doneView");
  check(!document.querySelector(".markPads"), "jump shortcuts still present");
  const final = await snap();
  notes.starts = final.view.board.decks.slice(0, 4).map((d) => d.starts);
  check(
    !final.late &&
      final.view.board.decks
        .slice(0, 4)
        .every((d, i) => d.starts === Number(i < 3)),
    "unexpected transport change",
  );
  await live(0, "fader", 0.7);
  await click("recording-settings");
  await click("record-performance");
  await click("recording-done");
  await click("record");
  const started = await until(
    "clip master running",
    (s) => s.record?.[2] && s.record[0] > 2 * HZ,
  );
  await click("speaker-mute");
  await until("native speakers mute", (s) => s.audio.local.speakers === 0);
  check(
    !document.querySelector('[data-id="clip-live"]'),
    "performance mode showed a live clip",
  );
  await click("record-flag");
  await wait(
    () => id("record-flag").dataset.at !== undefined,
    "live flag stored",
  );
  const flag = Number(id("record-flag").dataset.at);
  check(
    flag >= started.record![0] && !document.querySelector("dialog[open]"),
    "flag interrupted recording",
  );
  await photo("flag");
  check(
    id("toolbar-performance").getAttribute("aria-pressed") === "true",
    "toolbar reflects recording settings",
  );
  await click("toolbar-practice");
  check(
    id("toolbar-practice").getAttribute("aria-pressed") === "true",
    "practice mode selected",
  );
  await wait(
    () => !!document.querySelector('[data-id="clip-live"]'),
    "practice mode restores clip",
  );
  await click("clip-live");
  await wait(
    () => document.querySelector('[data-id="cut-grid"]'),
    "live clip grid",
  );
  const clipRange = () =>
    Object.fromEntries(
      ["start", "end", "width"].map((k) => [
        k,
        Number(id("cut-grid").dataset[k]),
      ]),
    );
  check(
    id("clip-flag-" + flag) && document.querySelector(".cutOverview .clipMark"),
    "missing clip flag",
  );
  const initial = clipRange();
  if (id("cut-snap").ariaPressed === "true") await click("cut-snap");
  await click("cut-plus");
  await click("cut-start");
  await click("cut-later");
  await click("cut-end");
  await click("cut-earlier");
  const selected = clipRange();
  check(
    selected.start === initial.start + 1 &&
      selected.end === initial.end - 1 &&
      selected.width < initial.width,
    "single-frame boundaries and zoom",
  );
  rangeInput("clip-fade_in", "100");
  rangeInput("clip-fade_out", "350");
  choose("clip-curve", "linear");
  await click("cut-minus");
  const checkClip = () => {
    const box = (q: string) =>
      find(".recordingClip " + q).getBoundingClientRect();
    const intersects = (a: DOMRect, b: DOMRect) =>
      a.left < b.right &&
      a.right > b.left &&
      a.top < b.bottom &&
      a.bottom > b.top;
    for (const index of [1, 2]) {
      const sel = ".clipFades label:nth-child(" + index + ")";
      const label = box(sel + " span"),
        slider = box(sel + " input"),
        value = box(sel + " output");
      check(
        label.right <= slider.left &&
          slider.width >= 80 &&
          slider.right <= value.left &&
          !intersects(box(sel), box(".clipFades select")),
        "fade label, slider and value overlap " + index,
      );
    }
    check(
      !intersects(
        box(".clipFades label:first-child"),
        box(".clipFades label:nth-child(2)"),
      ),
      "overlapping fades",
    );
    for (const edge of ["start", "end"]) {
      const flag = box(".cutHandle." + edge + " b"),
        wave = box(".cutWave");
      check(
        flag.left >= wave.left - 1 &&
          flag.right <= wave.right + 1 &&
          !intersects(flag, box(".fadeEnvelope")),
        "clipped " + edge + " flag",
      );
      check(
        box('[data-id="cut-' + edge + '"] span').right <
          box('[data-id="cut-' + edge + '"] b').left,
        "overlap " + edge + " time",
      );
    }
  };
  checkClip();
  await photo("live-clip");
  await screen(1170, 680, 1.6);
  checkClip();
  await photo("small-clip");
  await screen(1920, 1080, 1.25);
  await click("clip-copy");
  await wait(
    () =>
      document.querySelector('[data-id="clip-saved"][data-copied="true"]') ||
      document.querySelector(".recordingClip [role=alert]"),
    "WAV and file drop",
  );
  check(id("clip-saved").dataset.copied === "true", "clip clipboard");
  const activeRecording = (await snap()).record;
  check(
    activeRecording &&
      !activeRecording[3] &&
      activeRecording[0] > initial.end &&
      initial.end >= started.record![0],
    "clip paused or detached recorder",
  );
  await photo("copied-clip");
  const closeClip = () =>
    find('dialog[aria-label="Clip recording"] .popHead button').click();
  closeClip();
  await click("capture");
  await until("closed master", (s) => !s.record);
  const keyName = (await h.takes()).find((r) => r.name !== "example")!.name;
  notes.clip = {
    name: keyName,
    initial,
    selected,
    flag,
    fades: [100, 350],
    recordedAfter: activeRecording[0],
  };
  await click("takes");
  await wait(
    () => !!document.querySelector('[data-id="flag-clip-' + flag + '"]'),
    "clip from saved flag",
  );
  await click("clip-" + keyName);
  await wait(
    () => document.querySelector('[data-id="cut-grid"]'),
    "recordings list clip",
  );
  check(clipRange().end > initial.end, "wrong saved master");
  closeClip();
  await click("open-" + keyName);
  await click("review-confirm");
  await until("review", (s) => s.review);
  await click("flag-" + flag);
  const review = await until(
    "flag review jump",
    (s) => s.review?.cursor === flag,
  );
  check(review.audio.local.speakers === 0, "speaker level changed on review");
  await click("speaker-mute");
  await until("restore speakers", (s) => s.audio.local.speakers === 1);
  await click("clip-review");
  await click("preview-in");
  check(id("preview-in").ariaPressed === "true", "review clip listen");
  await click("preview-in");
  closeClip();
  const end = (await snap()).review;
  check(
    end?.cursor === review.review?.cursor && !end?.playing,
    "review audition moved the saved position",
  );
}
