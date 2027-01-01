import { blank, send, type Library } from "./api";
import {
  ab,
  check,
  chooseKey,
  click,
  cueSecondDeck,
  input,
  key,
  layoutCheck,
  lib,
  live,
  loadRow,
  rowMenu,
  selector,
  sleep,
  snap,
  takes,
  until,
  wait,
  type Report,
} from "./trial-driver";

const dom = (q: string) => document.querySelector<HTMLInputElement>(q)!;
const amount = () => Number(dom('[data-pane="0"] .rowCount').textContent);

async function audioTabs(notes: Report) {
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
}

async function filterTempo(search: HTMLInputElement, notes: Report) {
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
}

async function simultaneousStop(notes: Report) {
  // Both demo tracks run at their native 174 BPM. The source offsets differ,
  // but the distance travelled between two common snapshots must be equal.
  await click("play-all");
  const running = ab(
    await until("both decks playing", (s) => ab(s).every((d) => d.playing)),
  );
  await sleep(120);
  await click("stop-all");
  const stopped = ab(
    await until("both decks stopped", (s) => ab(s).every((d) => !d.playing)),
  );
  const frames = stopped.map((d, i) => d.pos - running[i].pos);
  notes.stopFrames = frames;
  check(
    frames[0] > 0 && frames[0] === frames[1],
    "Stop all split the decks across audio samples",
  );
  await sleep(150);
  check(
    ab(await snap()).every((d, i) => !d.playing && d.pos === stopped[i].pos),
    "A deck moved after Stop all",
  );
}

async function filterKeys(list: Library, notes: Report) {
  await click("demo");
  await until("initial pair", (s) => ab(s).every((d) => d.length));
  await click("edit0");
  await click("editor-info");
  input(dom('input[name="title"]'), "Daybreak Wire");
  chooseKey("8A");
  await click("editor-grid");
  input(dom('input[name="grid"]'), "0.02");
  await click("saveEdit");
  await until("manual grid", (s) => s.view.board.decks[0].marks.grid === 960);
  const keyFilter = document.querySelector<HTMLButtonElement>(
    'button[aria-label="Key"]',
  )!;
  keyFilter.click();
  const picker = keyFilter.parentElement!.querySelector(".keyPicker")!;
  await wait(
    () => picker.querySelectorAll(".keyGrid button").length === 12,
    "key pairs",
  );
  const pair = picker.querySelector<HTMLButtonElement>('[data-key="8A/11B"]')!;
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
            ["Am", "8A", "A", "11B"].includes(t.key) || t.id === list.demos[0],
        ).length,
    "paired key results",
  );
  keyFilter.click();
  picker.querySelector<HTMLButtonElement>('[data-mode="1"]')!.click();
  await wait(() => picker.querySelector('[data-key="8A"]'), "minor key option");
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
  await simultaneousStop(notes);
  await click("demo");
  const reloaded = await until("reload by exact hash", (s) =>
    ab(s).every((d) => d.rev === 2 && d.length),
  );
  check(
    ab(reloaded).every((d, i) => d.id === list.demos[i]),
    "wrong same-title edit",
  );
  notes.reloaded = ab(reloaded).map((d) => d.id);
}

async function transport(notes: Report) {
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
}

async function protectLiveDeck() {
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
}

export async function controls(notes: Report) {
  const list = await lib();
  const search = dom('input[aria-label="Search"]');
  await audioTabs(notes);
  await filterTempo(search, notes);
  await filterKeys(list, notes);
  await transport(notes);
  await protectLiveDeck();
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
    "Stop all on one audio sample",
    "duplicate title",
    "8 bar jump, loop, countdown, nudge",
    "parked pitch and range",
    "key lock",
    "hold Cue, release, end stop",
    "live deck protection",
    "WAV without replay",
  ];
}

export async function response(notes: Report) {
  await click("demo");
  const pair = await until("two warm edits", (s) =>
    ab(s).every((d) => d.length),
  );
  const cue = pair.view.board.decks[1].marks.cue;
  await cueSecondDeck();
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
      const el = document.querySelector<HTMLButtonElement>(selector("play1"));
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
    play.dispatchEvent(new MouseEvent("click", { detail: 1, bubbles: true }));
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
        s.view.board.decks[1].starts === at.view.board.decks[1].starts + 1 &&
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
    .map((p, i) => Math.min(times[i], p.arm + times[i] - p.click - minOffset));
  const lower = probes
    .slice(5)
    .map((p, i) => Math.max(toMix[i], p.arm + times[i] - p.click - maxOffset));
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
}

export async function preview(
  name: string,
  notes: Report,
  report: (result: Report) => Promise<unknown>,
) {
  await click("demo");
  await until("pair loaded", (s) => ab(s).every((d) => d.length));
  if (name === "preview") {
    const list = await lib();
    for (const i of [2, 3] as const) {
      await loadRow(i, list.demos[i]);
    }
    await until("all four loaded", (s) =>
      s.view.board.decks.every((d, i) =>
        i < 4 ? d.length && d.id === list.demos[i] : d.id === blank,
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
}
