// Exercises the actual desktop controls in two launches of one lab profile.
// Synthetic pointer events have no physical pointer to capture.
import { send, blank, type Snapshot, type Song } from "./api";
import type { harness } from "./trial";
import { invoke } from "@tauri-apps/api/core";
import { changeScale } from "./visible-audio";

function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}
function find<T extends HTMLElement = HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  check(el, "Missing " + selector);
  return el;
}
function byId<T extends HTMLElement = HTMLElement>(name: string) {
  return find<T>('[data-id="' + name + '"]');
}
function pointer(el: Element, type: string, x = 0, held = false, free = false) {
  el.dispatchEvent(
    new PointerEvent("pointer" + type, {
      bubbles: true,
      cancelable: true,
      pointerType: "mouse",
      pointerId: 1,
      isPrimary: true,
      button: 0,
      buttons: held ? 1 : 0,
      shiftKey: free,
      clientX: x,
      clientY: el.getBoundingClientRect().y + 5,
    }),
  );
}
async function pausedDrag(h: typeof harness) {
  const before = (await h.snap()).view.board.decks[0];
  const surface = find('.wave.detail[data-loaded-id="' + before.id + '"]');
  const box = surface.getBoundingClientRect();
  const origin = box.left + box.width * 0.85;
  const dt = 5.5 * 48000;
  const span = (Number(surface.dataset.beats) * 2880000) / before.marks.bpm;
  const x = origin - (dt * box.width) / span;
  const goal = before.pos + dt;
  check(
    !before.playing && goal < before.length,
    `paused drag setup: playing=${before.playing}, goal=${goal}, length=${before.length}`,
  );
  Object.defineProperty(surface, "setPointerCapture", {
    value: () => {},
    configurable: true,
  });
  try {
    pointer(surface, "down", origin, true);
    pointer(surface, "move", x, true);
    await h.until(
      "paused drag starts",
      (s) => s.view.board.decks[0].jog?.touch,
    );
    const atGoal = await h.until("paused drag lands", (s) => {
      const d = s.view.board.decks[0];
      return !d.jog?.touch && Math.abs(d.pos - goal) < 4800;
    });
    const landed = atGoal.view.board.decks[0].pos;
    pointer(surface, "up", x);
    await h.sleep(175);
    const d = (await h.snap()).view.board.decks[0];
    check(
      !d.playing && !d.jog?.touch && d.pos === landed,
      "paused release restarted motion",
    );
    return { from: before.pos, landed };
  } finally {
    Reflect.deleteProperty(surface, "setPointerCapture");
  }
}

function phaseError({ view: { board } }: Snapshot) {
  const beats = board.decks
    .slice(0, 2)
    .map((d) => ((d.pos - d.marks.grid) * d.marks.bpm) / 2880000);
  const diff = beats[0] - beats[1];
  return Math.abs(diff - Math.round(diff));
}
export async function tempoTest(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { snap, click, until, live, lib, input, wait, sleep, takes } = h;
  const row = (id: string) =>
    document.querySelector<HTMLElement>(
      '[data-pane="0"] .song[data-track="' + id + '"]',
    );
  const mark = async (event: string) => {
    await sleep(120);
    await send("qa_phase", { phase: event, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + event }),
      "captured " + event,
    );
  };
  const close = async () => {
    find<HTMLButtonElement>(
      'dialog[open] .popHead button[aria-label="Close"]',
    ).click();
    await wait(() => !document.querySelector("dialog[open]"), "closed editor");
  };
  const select = async (song: Song) => {
    const search = find<HTMLInputElement>('input[aria-label="Search"]');
    input(search, song.title);
    const line = await wait(
      () => row(song.id),
      "double click row " + song.title,
    );
    line.click();
    line.dispatchEvent(
      new MouseEvent("dblclick", {
        button: 0,
        detail: 2,
        bubbles: true,
        cancelable: true,
      }),
    );
  };
  const start = await snap();
  check(
    start.view.board.decks.every((d) => d.id === blank) &&
      start.view.board.tempo_master == null &&
      !start.record,
    "cold launch must be empty",
  );
  check(
    byId("window-menu") && byId("window-close") && byId("window-minimize"),
    "Window controls",
  );
  if (name === "tempo-grip") {
    // Start with four paused tracks even in a fresh Practice profile.
    if (byId("autoplay").getAttribute("aria-pressed") === "true")
      await click("autoplay");
    const library = await lib();
    const decks = [0, 1, 2, 3] as const;
    for (const i of decks) {
      await select(library.songs.find((t) => t.id === library.demos[i])!);
      const loaded = await until(
        "load " + i,
        (s) => s.view.board.decks[i].length,
      );
      const d = loaded.view.board.decks[i];
      if (!d.lock) await click("lock" + i);
      if (i && !d.sync) await click("sync" + i);
      await live(i, "seek", 480123 + 13081 * i);
      await live(i, "fader", 1);
    }
    const zoom = () => find(".wave.detail.loaded").dataset.beats;
    const originalZoom = zoom();
    const magnification = () =>
      Number(document.documentElement.dataset.textPercent);
    const base = magnification();
    const resize = async (key: string, code: string, next: number) => {
      const consumed = !find('input[aria-label="Search"]').dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ctrlKey: true,
          shiftKey: key === "+",
          key,
          code,
        }),
      );
      check(consumed, "Unconsumed text shortcut " + code);
      await wait(() => magnification() === next, "text size " + next);
      check(
        zoom() === originalZoom &&
          (await send<{ values: Record<string, unknown> }>("settings")).values[
            "display.textSize"
          ] === (key === "0" ? 0 : next),
        "zoom affected waveform or was not saved",
      );
    };
    await resize("+", "Equal", base + 10);
    await resize("-", "Minus", base);
    await resize("-", "NumpadSubtract", base - 10);
    await resize("+", "NumpadAdd", base);
    await resize("=", "Equal", base + 10);
    await resize("0", "Digit0", base);
    await click("size-up");
    await wait(() => magnification() === base + 10, "increase text size");
    await resize("-", "Minus", base);
    await click("size-down");
    await wait(() => magnification() === base - 10, "decrease text size");
    await click("size-reset");
    await wait(() => magnification() === base, "reset text size");
    check(zoom() === originalZoom, "text size changed waveform zoom");
    notes.text = { base, originalZoom, shortcuts: 7, buttons: 3 };
    await click("record");
    notes.paused = await pausedDrag(h);
    for (const i of decks) await click("play" + i);
    await until("four decks", (s) =>
      s.view.board.decks.slice(0, 4).every((d) => d.playing && d.lock),
    );
    const observations = [];
    for (const leader of [0, 1] as const) {
      if (leader) {
        await click("master-deck1");
        if (!(await snap()).view.board.decks[0].sync) await click("sync0");
      }
      await until(
        "all following",
        (s) =>
          s.view.board.tempo_master === leader &&
          s.view.board.decks
            .slice(0, 4)
            .every((d, i) => i === leader || (d.sync && d.leader === leader)),
      );
      for (const mode of ["detail", "overview"]) {
        for (const i of [1, 0] as const) {
          const before = (await snap()).view;
          const d = before.board.decks[i];
          const surface = find(
            ".wave." + mode + '[data-loaded-id="' + d.id + '"]',
          );
          const box = surface.getBoundingClientRect();
          const origin = box.x + box.width * 0.5;
          const x =
            mode === "detail"
              ? origin - 166
              : Math.round(
                  box.x + box.width * (0.2937 + leader * 0.12 + i * 0.03),
                );
          const target = Math.round(((x - box.x) / box.width) * d.length);
          Object.defineProperty(surface, "setPointerCapture", {
            value: () => {},
            configurable: true,
          });
          try {
            pointer(surface, "down", origin, true);
            pointer(surface, "move", x, true);
            await until(
              "held " + mode,
              (s) => s.view.board.decks[i].jog?.touch,
            );
            await sleep(65);
            pointer(surface, "up", x);
          } finally {
            Reflect.deleteProperty(surface, "setPointerCapture");
          }
          const released = (
            await until(
              "released " + mode,
              (s) => !s.view.board.decks[i].jog?.touch && s.view.at > before.at,
            )
          ).view;
          const source = released.board.decks[leader];
          check(
            released.board.tempo_master === leader &&
              released.board.decks
                .slice(0, 4)
                .every((d) => d.starts === 1 && d.playing),
            "changed master or started twice",
          );
          const error = Math.abs(
            source.pos -
              before.board.decks[leader].pos -
              (released.at - before.at),
          );
          if (i !== leader)
            check(
              error < 0.01,
              "master moved by " +
                error +
                " frames on " +
                mode +
                " follower drag",
            );
          const beats = released.board.decks
            .slice(0, 4)
            .map((d) => ((d.pos - d.marks.grid) * d.marks.bpm) / 2880000);
          const phase = Math.max(
            ...beats.map((b) =>
              Math.abs(b - beats[leader] - Math.round(b - beats[leader])),
            ),
          );
          check(
            phase < 1e-5,
            "left follower out of phase on " + mode + " " + phase,
          );
          observations.push({
            mode,
            master: leader + 1,
            dragged: i + 1,
            phase,
            masterErrorFrames: i !== leader ? error : null,
            target: mode === "overview" ? target : null,
          });
        }
      }
    }
    notes.drags = observations;
    await click("capture");
    await until("stopped recording", (s) => !s.record);
    await wait(
      async () =>
        (await takes()).some(
          (t) => t.name !== "example" && t.info.replay && t.info.wav,
        ),
      "recorded gestures",
    );
    return;
  }
  await send("qa_screen", { width: 1920, height: 1080, scale: 1.25 });
  await sleep(350);
  if (name === "tempo-art") {
    const { checkDrag } = await import("./track-drag-test");
    await checkDrag(notes, h, mark);
    return;
  }
  if (name === "tempo-review") {
    const library = await lib();
    const song = library.songs.find((t) => t.title.startsWith("Harbor"));
    check(
      song?.tagged && song.marks.bpm === 174,
      "saved grid must beat automatic analysis",
    );
    check(
      library.catalog?.local[song.id]?.cues.length === 2,
      "saved suggestion lost or duplicated",
    );
    const {
      deck_settings: p,
      view: { board: b, phones },
      pads,
    } = start;
    check(
      p.sync &&
        p.lock &&
        p.remember &&
        pads.banks[0] === "loop" &&
        b.decks[1].assign === 0,
      "remember routing, pad tab and defaults",
    );
    check(
      b.output?.eq.mid === 2 &&
        b.output?.compressor &&
        phones.eq?.low === 4 &&
        !phones.cue.some(Boolean),
      "independent EQ survived",
    );
    await select(song);
    await until("custom deck 1", (s) => {
      const board = s.view.board,
        d = board.decks[0];
      return (
        d.length &&
        d.id === song.id &&
        board.tempo_master === 0 &&
        d.sync &&
        !d.lock
      );
    });
    await select(library.songs.find((t) => t.id === library.demos[1])!);
    await until("deck 2 defaults", (s) => {
      const d = s.view.board.decks[1];
      return d.length && d.sync && d.leader === 0 && d.lock && d.assign === 0;
    });
    await click("edit0");
    await click("points0");
    await wait(
      () => document.querySelector('[data-id="phrase-markers"]'),
      "recomputed suggestions",
    );
    check(
      document.querySelectorAll(".editorEntry[data-cue]").length === 2,
      "mixing suggestions into saved cues",
    );
    await mark("saved-cues");
    await close();
    const items = (await takes()).filter((t) => t.name !== "example");
    check(
      items.length === 1 && items[0].info.wav && items[0].info.replay,
      "single record action",
    );
    notes.recording = items[0].name;
    await click("window-minimize");
    await wait(
      () => invoke<boolean>("caption", { action: "minimized" }),
      "minimize in lab",
    );
    notes.minimized = true;
    notes.restart = {
      defaults: p,
      master: b.output,
      phones: phones.eq,
      tab: pads.banks[0],
      cues: 2,
      saved: library.catalog.local[song.id]!.cues.map((c) => ({
        at: c.at,
        name: c.name,
      })).sort((a, b) => a.at - b.at),
    };
    return;
  }
  check(
    !start.deck_settings.sync &&
      !start.deck_settings.lock &&
      start.deck_settings.remember,
    "new defaults",
  );
  const zoomed = () => invoke<boolean>("caption", { action: "maximized" });
  const initialSize = await zoomed();
  await click("window-maximize");
  await wait(async () => (await zoomed()) !== initialSize, "toggle window");
  await click("window-maximize");
  await wait(async () => (await zoomed()) === initialSize, "restore window");
  notes.restore = true;
  await click("viewPrefs");
  const beforeVisibility = (await snap()).deck_settings;
  await click("pref-pads");
  await click("pref-pads");
  check(
    JSON.stringify((await snap()).deck_settings) ===
      JSON.stringify(beforeVisibility),
    "layout changes preserve deck defaults",
  );
  await click("all-settings");
  check(
    !document.querySelector('.settingsPage [data-id^="pref-"]'),
    "layout switches stay in the Layout panel",
  );
  await click("settings-decks");
  check(
    !document.querySelector('[data-id="pref-sync"]'),
    "load settings separate from visibility",
  );
  await click("load-sync");
  await until(
    "sync only",
    (s) => s.deck_settings.sync && !s.deck_settings.lock,
  );
  await click("load-lock");
  await until("both set", (s) => s.deck_settings.sync && s.deck_settings.lock);
  await mark("deck-defaults");
  await click("settings-back");
  await click("import");
  const library = await wait(async () => {
    const l = await lib();
    return l.songs.some((t) => t.title.startsWith("Harbor") && t.tagged)
      ? l
      : undefined;
  }, "analyzed file");
  const fresh = library.songs.find((t) => t.title.startsWith("Harbor"))!;
  await until("analysis finished", (s) => !s.grids && !s.importing.active);
  const scanned = await lib();
  check(
    scanned.songs.some(
      (t) => t.id === fresh.id && t.tagged && t.marks.bpm === 174,
    ),
    "missing tempo should be searchable before loading",
  );
  check(
    scanned.songs.some((t) => t.title.startsWith("Room tone") && !t.tagged),
    "assigned a tempo to silence",
  );
  notes.analysis = true;
  const demos = library.demos.map((id) =>
    library.songs.find((x) => x.id === id)!,
  );
  await select(fresh);
  const ready = await until(
    "first tempo master",
    (s) => s.view.board.decks[0].length && s.view.board.tempo_master === 0,
  );
  const d = ready.view.board.decks[0];
  check(
    d.id === fresh.id &&
      d.sync &&
      d.lock &&
      d.marks.bpm === 174 &&
      Math.abs(d.marks.grid - 10224) < 720,
    "grid from plain WAV " + JSON.stringify(d.marks),
  );
  notes.auto = d.marks;
  await wait(
    async () =>
      (await lib()).songs.find(
        (s) => s.id === d.id && s.tagged && s.marks.bpm === 174,
      ),
    "searchable tempo",
  );
  for (const i of [1, 2, 3] as const) {
    // Keep an independent copy of the same edit on deck 3.
    const choice = i === 2 ? fresh : demos[i];
    await select(choice);
    await until(
      "empty deck " + i,
      (s) =>
        s.view.board.decks[i].id === choice.id && s.view.board.decks[i].length,
    );
  }
  const before = (await snap()).view.board.decks.map((d) => [
    d.id,
    d.rev,
    d.starts,
  ]);
  await select(demos[0]);
  await sleep(400);
  check(
    JSON.stringify(before) ===
      JSON.stringify(
        (await snap()).view.board.decks.map((d) => [d.id, d.rev, d.starts]),
      ),
    "full deck replacement",
  );
  notes.loaded = before.length;
  input(find<HTMLInputElement>('input[aria-label="Search"]'), "");
  await click("lock0");
  await click("mode-0-loop");
  find<HTMLButtonElement>('[data-midi="b.routethru"]').click();
  await until(
    "deck preferences",
    (s) =>
      s.view.board.decks[1].assign === 0 &&
      !s.view.board.decks[0].lock &&
      s.pads.banks[0] === "loop",
  );
  // Selecta suggests its own grid once the saved one differs.
  const moveGrid = async (way: string) => {
    await click("edit0");
    for (let i = 0; i < 5; i++) await click("grid-" + way);
    await mark("grid");
    await click("saveEdit");
    await wait(() => !document.querySelector(".editorWorkspace"), "saved grid");
  };
  await moveGrid("later");
  await click("edit0");
  await wait(
    () => document.querySelector('[data-id="grid-preview"]'),
    "grid suggestions",
  );
  await click("grid-preview");
  check(
    byId("grid-preview").textContent?.includes("Undo"),
    "preview before applying",
  );
  await click("grid-preview");
  await close();
  await moveGrid("earlier");
  await click("edit0");
  await click("points0");
  await click("phrase-markers");
  const beat = (60 * 48000) / d.marks.bpm;
  const expected = (n: number) => Math.round(d.marks.grid + n * beat);
  function checkCue(n: number, bass = false) {
    return wait(
      () =>
        Array.from(
          document.querySelectorAll<HTMLElement>(".phraseEntries .editorEntry"),
        ).find(
          (e) =>
            Math.abs(Number(e.dataset.frame) - expected(n)) <= 1 &&
            e.dataset.bass === String(bass),
        ),
      "marker at beat " + n,
    );
  }
  let drop = await checkCue(120);
  let bass = await checkCue(128, true);
  check(
    drop.dataset.drop === "true" && bass.textContent?.includes("8 beats later"),
    "late bass and phrase",
  );
  const pos = (await snap()).view.board.decks[0].pos;
  const listen = (el: HTMLElement) =>
    el.querySelector<HTMLButtonElement>(".cueListen")!;
  const keep = (el: HTMLElement) =>
    el.querySelector<HTMLButtonElement>(".cueKeep")!;
  drop.querySelector<HTMLButtonElement>(".editorShow")!.click();
  await wait(() => drop.dataset.active === "true", "cursor on drop");
  listen(drop).click();
  const first = await until(
    "first preview",
    (s) =>
      s.cue_preview != null &&
      s.audition != null &&
      s.audition >= expected(116),
  );
  check(
    first.view.board.decks[0].pos === pos && first.audio.separate,
    "preview moved the transport",
  );
  await wait(() => listen(drop).ariaPressed === "true", "preview button");
  listen(bass).click();
  const next = await until(
    "bass preview",
    (s) =>
      s.cue_preview != null &&
      s.cue_preview !== first.cue_preview &&
      s.audition != null &&
      s.audition >= expected(124),
  );
  check(
    next.view.board.decks[0].pos === pos &&
      next.view.board.decks[0].starts === 0,
    "listening started a deck",
  );
  await wait(
    () => listen(bass).ariaPressed === "true" && bass.dataset.active === "true",
    "bass selected",
  );
  await mark("automatic-cues");
  keep(bass).click();
  await wait(
    () => !keep(bass).isConnected || keep(bass).textContent?.includes("Saved"),
    "save bass",
  );
  bass = await checkCue(128, true);
  drop = await checkCue(120);
  await wait(
    () => keep(bass).textContent?.includes("Saved") && !keep(drop).disabled,
    "bass saved independently",
  );
  keep(drop).click();
  await wait(
    () => !keep(drop).isConnected || keep(drop).textContent?.includes("Saved"),
    "save drop",
  );
  drop = await checkCue(120);
  await wait(
    () => keep(drop).textContent?.includes("Saved"),
    "phrase saved too",
  );
  await close();
  await until("window close silences preview", (s) => s.audition == null);
  await click("edit2");
  await click("points2");
  await click("phrase-markers");
  const original = await checkCue(128);
  check(
    original.textContent?.includes("Drop"),
    "other deck's original drop moved",
  );
  check(
    !document.querySelector('.phraseEntries [data-bass="true"]'),
    "custom offsets crossed decks",
  );
  await close();
  notes.cues = {
    phrase: expected(120),
    bass: expected(128),
    otherDeck: Number(original.dataset.frame),
    first: first.audition,
    second: next.audition,
  };
  const note = find<HTMLElement>(".deck.b [data-key-hint]");
  check(!note.title && note.textContent === "7A", "Camelot Dm");
  pointer(note, "over");
  await sleep(220);
  check(!document.querySelector(".deckHint"), "early hover");
  await wait(
    () => document.querySelector(".deckHint")?.textContent?.includes("D minor"),
    "other key",
  );
  await mark("other-key");
  pointer(note, "down", 1, true);
  await wait(
    () => !document.querySelector(".deckHint"),
    "pointer cancels hint",
  );
  pointer(note, "up");
  await sleep(890);
  check(
    !document.querySelector(".deckHint"),
    "hint reappeared during interaction",
  );
  notes.key = true;
  const deck1 = find(".wave.detail.loaded");
  const zoom = Number(deck1.dataset.beats);
  const overview = find(".wave.overview.loaded");
  for (const deltaY of [-100, 100]) {
    check(
      overview.dispatchEvent(
        new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY }),
      ),
      "The full-track overview must leave the detail zoom alone",
    );
    await sleep(40);
    check(
      Number(deck1.dataset.beats) === zoom,
      "Overview moved the beat range",
    );
  }
  for (const deltaY of [100, -100]) {
    const used = !deck1.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY }),
    );
    check(used, "zoom should consume wheel");
    await wait(
      () =>
        Number(deck1.dataset.beats) ===
        (deltaY > 0 ? changeScale(zoom, true, Infinity) : zoom),
      "wheel zoom",
    );
  }
  notes.zoom = zoom;
  await live(0, "seek", 480000);
  await live(1, "seek", 651234);
  await live(0, "fader", 1);
  await live(1, "fader", 1);
  await click("record");
  await until("one click record", (s) => s.record?.[1] && s.record?.[2]);
  check(
    !document.querySelector("dialog[open]"),
    "record should start immediately",
  );
  // The two recording formats must exclude headphone-only previews.
  await click("edit0");
  await click("points0");
  await click("phrase-markers");
  const recordingBass = await checkCue(128, true);
  listen(recordingBass).click();
  const during = await until(
    "private preview during capture",
    (s) => s.cue_preview != null && s.record && s.view.levels.master === 0,
  );
  await sleep(180);
  listen(recordingBass).click();
  const stopped = await until(
    "stop preview by button",
    (s) => s.audition == null,
  );
  await close();
  notes.previewDuringRecord = [during.record![0], stopped.record![0]];
  await click("play0");
  await click("play1");
  await until(
    "start both",
    (s) => s.view.board.decks[0].playing && s.view.board.decks[1].playing,
  );
  await click("sync1");
  await until("sync released", (s) => !s.view.board.decks[1].sync);
  await click("sync1");
  await until(
    "sync beat",
    (s) => s.view.board.decks[1].sync && phaseError(s) < 1e-5,
  );
  const measured = [];
  for (const mode of ["detail", "overview"]) {
    for (const i of [0, 1] as const) {
      const id = before[i][0];
      const surface = find(".wave." + mode + '[data-loaded-id="' + id + '"]');
      const rect = surface.getBoundingClientRect();
      const origin = rect.x + rect.width / 2;
      // Browser-generated drag events supply capture. Synthesized events
      // target this element directly, so stub only the native capture call.
      Object.defineProperty(surface, "setPointerCapture", {
        value: () => {},
        configurable: true,
      });
      try {
        pointer(surface, "down", origin, true);
        if (mode === "detail") {
          pointer(surface, "move", origin - 186, true);
          const moving = await until(
            "held jog",
            (s) => !!s.view.board.decks[i].jog?.touch,
          );
          await sleep(175);
          const held = (await snap()).view.board.decks[i];
          check(
            held.jog?.touch &&
              held.jog.velocity === 0 &&
              Math.abs(held.pos - moving.view.board.decks[i].pos) < 12000,
            "pointer drifted while held",
          );
          pointer(surface, "move", origin, true);
          await until(
            "scrub back",
            (s) =>
              s.view.board.decks[i].jog?.velocity === 0 &&
              s.view.board.decks[i].pos < held.pos,
          );
        } else {
          pointer(surface, "move", origin - 41, true);
          await until(
            "track overview scrub",
            (s) => s.view.board.decks[i].jog?.touch,
          );
        }
        pointer(surface, "up", origin - 41);
      } finally {
        Reflect.deleteProperty(surface, "setPointerCapture");
      }
      const release = await until(
        "snap follower",
        (s) => !s.view.board.decks[i].jog?.touch && phaseError(s) < 1e-5,
      );
      check(
        release.view.board.tempo_master === 0 &&
          release.view.board.decks
            .slice(0, 2)
            .every((d) => d.playing && d.starts === 1),
        "scrub moved master or restarted a deck",
      );
      measured.push({
        mode,
        deck: i + 1,
        phaseErrorBeats: phaseError(release),
      });
    }
  }
  notes.release = measured;
  await mark("mix");
  await click("master-deck1");
  await until(
    "named tempo master",
    (s) =>
      s.view.board.tempo_master === 1 && s.view.board.decks[0].leader === 1,
  );
  await live(1, "fader", 0);
  await until("audible master", (s) => s.view.board.tempo_master === 0);
  await live(1, "fader", 1);
  notes.handoff = true;
  await click("output-master");
  await click("bus-advanced");
  check(
    byId("bus-compressor").getAttribute("aria-checked") === "true",
    "fresh compressor",
  );
  await click("bus-compressor");
  await until("bypass", (s) => !s.view.board.output?.compressor);
  await click("bus-compressor");
  await until("enable", (s) => !!s.view.board.output?.compressor);
  input(byId("master-mid"), "2");
  input(byId("bus-threshold"), "-34");
  await until(
    "bus",
    (s) =>
      s.view.board.output?.compressor &&
      s.view.board.output.eq.mid === 2 &&
      (s.view.levels.compression ?? 0) > 0,
  );
  await wait(
    () => byId("reduction-db").classList.contains("reducing"),
    "gain reduction visible",
  );
  await mark("output");
  await click("bus-phones");
  input(byId("phones-low"), "4");
  await until(
    "private EQ",
    (s) => s.view.phones.eq?.low === 4 && s.view.board.output?.eq.low === 0,
  );
  await mark("headphones");
  await click("bus-close");
  await click("play0");
  await until("stopped master", (s) => s.view.board.tempo_master === 1);
  await click("play1");
  await click("capture");
  await until("stopped recording", (s) => !s.record);
  await wait(
    async () =>
      (await takes()).some(
        (t) => t.name !== "example" && t.info.wav && t.info.replay,
      ),
    "recorded both",
  );
}
