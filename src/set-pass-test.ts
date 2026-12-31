import { send, HZ, type Snapshot } from "./api";
import type { harness } from "./trial";
function check(value: unknown, label: string): asserts value {
  if (!value) throw Error(label);
}
function element(id: string) {
  const el = document.querySelector<HTMLElement>('[data-id="' + id + '"]');
  check(el, id);
  return el;
}
function getBox() {
  const { origin, width, start, end } = element("cut-grid").dataset;
  return {
    from: Number(origin),
    width: Number(width),
    start: Number(start),
    end: Number(end),
  };
}
export async function setPass(
  name: string,
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, live, snap, wait, until, sleep } = h;
  const shot = async (phase: string) => {
    await sleep(105);
    await send("qa_phase", { phase, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + phase }),
      "capture " + phase,
    );
  };
  const close = async () => {
    const close = document.querySelector<HTMLButtonElement>(
      'dialog[open] :is([data-id="editor-back"], .popHead button[aria-label="Close"])',
    );
    check(close, "dialog close");
    close.click();
    await wait(() => !document.querySelector("dialog[open]"), "closed");
  };
  const ready = async () =>
    until(
      "demo pair",
      (s) => s.view.board.decks[0].length && s.view.board.decks[1].length,
    );
  await send("qa_screen", { width: 1920, height: 1080, scale: 1.25 });
  // Studio prepares by default. The restart must show the cache alone.
  if (name === "set-pass-review")
    await send("deck_setting", { setting: "studio", on: false });
  await click("demo");
  const loaded = await ready();
  const start = HZ * 45;
  await live(0, "seek", start);
  const page = Math.floor(start / (HZ * 6));
  const detailed = (s: Snapshot) =>
    s.stems?.decks[0]?.ready.some((x) => x.from <= page && x.until > page);
  const savedLook = async () => {
    const notes = (await h.lib()).catalog?.local[loaded.view.board.decks[0].id];
    const marker = notes?.cues.find((x) => x.name === "Bass returns");
    const look = marker && (notes?.styles?.[marker.key] ?? marker.art);
    return look?.ink === "violet" && look?.icon === "drop" && look;
  };
  if (name === "set-pass-review") {
    notes.restoredCue = await wait(savedLook, "cue appearance on restart");
    const before = performance.now();
    const restored = await until("cached middle", detailed);
    notes.cachedAfterMs = Math.round(performance.now() - before);
    check(!restored.stems?.decks[0]?.preparing, "cache started a model");
    notes.cached = restored.stems?.decks[0]?.ready;
    const list = await h.takes();
    const saved = list.find((t) => t.name !== "example" && t.info.replay);
    check(saved, "recorded mix");
    await click("play0");
    await until("playing", (s) => s.view.board.decks[0].playing);
    await click("takes");
    await click("open-" + saved.name);
    await shot("confirm");
    await click("review-cancel");
    check(
      (await snap()).view.board.decks[0].playing,
      "cancel stopped playback",
    );
    await click("open-" + saved.name);
    await click("review-confirm");
    const reviewed = await until("review", (s) => !!s.review);
    notes.review = reviewed.review?.key;
    check(
      !document.querySelector(".recordedMaster"),
      "missing Studio cache forced master fallback",
    );
    await send("seek", { at: 0 });
    await click("listen");
    await until("listening", (s) => s.review?.playing);
    const values: number[] = [];
    const cols = () =>
      Array.from(
        document.querySelectorAll(".audit th"),
        (el) => el.getBoundingClientRect().width,
      );
    const original = cols();
    check(original.length === 9, "review table");
    const t = performance.now();
    while (performance.now() - t < 650) {
      await new Promise(requestAnimationFrame);
      const node = element("replay-needle");
      values.push(node.getBoundingClientRect().left);
      check(
        cols().every((v, i) => v === original[i]),
        "column changed size",
      );
    }
    notes.readouts = {
      widths: original,
      frames: values.length,
      positions: new Set(values).size,
    };
    check(
      new Set(values).size >= Math.max(5, values.length * 0.65),
      "review rate",
    );
    await shot("review");
    return;
  }
  check(loaded.stems?.available, "packaged stem engine");
  // A quick UI check can reuse exactly one verified region from an
  // earlier real inference. The runner asserts which path actually ran.
  await sleep(330);
  if (!detailed(await snap())) {
    // Preparation starts on load; the seek moves the playhead section
    // ahead of the rest of the track.
    check((await snap()).stems?.decks[0]?.preparing, "Studio by default");
    await wait(
      async () =>
        (await snap()).stems?.decks[0]?.active?.includes(page) === true,
      "current section first",
      60000,
    );
    notes.startedPage = page;
  } else notes.reusedPage = page;
  await click("mode-0-sampler");
  await click("pad-options-0");
  await wait(() => document.querySelector('[data-id="cut-grid"]'), "grid");
  function selected(n: number) {
    const active = document.querySelectorAll(".cutDeck[aria-pressed=true]");
    check(
      active.length === 1 && active[0] === element("sample-source-" + n),
      "deck selection " + n,
    );
    const origin = document.querySelector<HTMLElement>(".cutOrigin");
    check(origin?.innerText === "Deck " + (n + 1), "source label " + n);
    check(
      getComputedStyle(active[0]).backgroundColor ===
        getComputedStyle(origin).color,
      "source highlight " + n,
    );
  }
  selected(0);
  await click("sample-source-1");
  await wait(
    () => document.querySelector('[data-id="cut-grid"]'),
    "second grid",
  );
  selected(1);
  const title = element("cut-title").innerText;
  await click("sample-source-0");
  await wait(
    () => document.querySelector('[data-id="cut-grid"]'),
    "first grid",
  );
  selected(0);
  check(element("cut-title").innerText !== title, "source title stale");
  await click("sample-source-1");
  await wait(
    () => document.querySelector('[data-id="cut-grid"]'),
    "second grid again",
  );
  selected(1);
  await click("cut-step-16");
  const wave = element("cut-wave"),
    initial = getBox();
  const wheel = async (deltaY: number, ratio: number) => {
    const box = wave.getBoundingClientRect();
    const used = !wave.dispatchEvent(
      new WheelEvent("wheel", {
        bubbles: true,
        cancelable: true,
        clientX: box.x + box.width * ratio,
        deltaY,
      }),
    );
    check(used, "sampler wheel ignored");
    await sleep(26);
  };
  let limits = 0;
  for (const deltaY of [-120, 120]) {
    const disabled = () =>
      element(deltaY < 0 ? "cut-plus" : "cut-minus").matches(":disabled");
    for (let n = 0; n < 32 && !disabled(); n++) await wheel(deltaY, 0.39);
    check(disabled(), "unreachable zoom stop");
    const previous = getBox();
    for (const ratio of [0.05, 0.92, 0.12]) await wheel(deltaY, ratio);
    check(
      JSON.stringify(previous) === JSON.stringify(getBox()),
      "wheel at limit panned",
    );
    limits++;
  }
  await click("cut-step-16");
  const box = element("view-box");
  // Synthetic events have no OS pointer. Exercise the same React handler,
  // substituting only native pointer capture, never browser state or geometry.
  const drag = async (side: string, dx: number, dy: number) => {
    const grip = side
      ? box.querySelector<HTMLElement>('[data-grip="' + side + '"]')
      : box;
    check(grip, "missing handle " + side);
    const rect = grip.getBoundingClientRect();
    check(rect.width >= 10 && rect.height >= 10, "tiny handle " + side);
    check(
      document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      ) === grip,
      "obstructed handle " + side,
    );
    box.setPointerCapture = () => {};
    try {
      for (const type of ["down", "move", "up"]) {
        grip.dispatchEvent(
          new PointerEvent("pointer" + type, {
            bubbles: true,
            cancelable: true,
            pointerId: 1,
            button: 0,
            isPrimary: true,
            pointerType: "mouse",
            clientX: rect.x + rect.width / 2 + (type === "down" ? 0 : dx),
            clientY: rect.y + rect.height / 2 + (type === "down" ? 0 : dy),
          }),
        );
        await sleep(38);
      }
    } finally {
      Reflect.deleteProperty(box, "setPointerCapture");
    }
    return getBox();
  };
  const before = getBox();
  const left = await drag("left", 22, 0);
  check(
    left.from > before.from &&
      left.from + left.width === before.from + before.width,
    "left edge moved both",
  );
  const right = await drag("right", -27, 0);
  check(
    right.width < left.width && right.from === left.from,
    "right edge moved both",
  );
  const body = await drag("", 53, -56);
  check(body.width < right.width && body.from > right.from, "combined drag");
  check(
    body.start === initial.start && body.end === initial.end,
    "view changed source cut",
  );
  notes.sampler = { limits, initial, left, right, body, title };
  await click("cut-step-16");
  await shot("sampler");
  await close();
  await click("mode-0-jump");
  await click("filters-0");
  await wait(
    () => document.querySelector(".filterCard:popover-open input"),
    "floating filters",
  );
  check(
    !document.querySelector("dialog[open]"),
    "filters blocked playback controls",
  );
  await shot("filter");
  await click("applyFilters");
  await click("audio");
  await click("obs-tab");
  await click("obs-toggle");
  await until("OBS active", (s) => s.obs && !s.obs.connected);
  check(element("obs-copy-options").matches(":enabled"), "OBS startup options");
  await shot("obs");
  await click("obs-toggle");
  await until("OBS off", (s) => !s.obs);
  await close();
  await click("tempo-lock0");
  await live(0, "pitch", 4);
  check((await snap()).view.board.decks[0].pitch === 0, "latch ignored");
  await click("tempo-lock0");
  await live(0, "pitch", 4);
  const master = await snap();
  if (!master.view.board.decks[0].lock) await click("lock0");
  const prepared = await wait(
    async () => {
      const v = await snap();
      const error = v.stems?.decks[0]?.error;
      if (error) throw Error(error);
      return detailed(v) && v.view.board.decks[0].detail ? v : null;
    },
    "prepared stem region",
    185000,
  );
  notes.prepared = prepared.stems?.decks[0];
  await click("parts-0");
  if (prepared.stems?.decks[0]?.preparing) await click("stem-prepare-0");
  check(
    document.querySelector(".overview .stemRanges i"),
    "stem coverage on overview",
  );
  await shot("detailed");
  await click("parts-0");
  await click("part-0-4");
  await click("loop-in0");
  await live(0, "beat_jump", 4);
  await until(
    "loop start survived beat jump",
    (s) => s.view.board.decks[0].jog?.pin === start,
  );
  await click("loop-out0");
  await until("four beats", (s) => s.view.board.decks[0].loop_out > start);
  const length = async () => {
    const d = (await snap()).view.board.decks[0];
    return d.loop_out - d.loop_in;
  };
  const first = await length();
  await click("loop-in0");
  const half = await length();
  await click("loop-out0");
  const full = await length();
  notes.loop = [first, half, full];
  check(
    first > 0 && Math.abs(full - first) < 1 && Math.abs(first / 2 - half) < 1,
    "loop controls",
  );
  await sleep(450);
  await shot("loop");
  await click("exit-loop0");
  await live(0, "seek", 30 * HZ);
  await live(1, "seek", 27 * HZ);
  if ((await snap()).view.board.tempo_master !== 0) await click("master-deck0");
  await click("align-0");
  const beforeAlign = (await snap()).view.board.decks;
  const layers = [0, 1].map(
    (side) => '[data-point="overview' + side + '"] .alignTargets',
  );
  await wait(
    () => layers.every((q) => document.querySelector(q)),
    "waveform cue targets",
  );
  const unchanged = async () => {
    const decks = (await snap()).view.board.decks;
    check(
      decks[0].pos === 30 * HZ && decks[1].pos === 27 * HZ,
      "alignment sought before second pick",
    );
  };
  // A press in the gap between cues must not reach the seek handler.
  const gap = document.querySelector<HTMLElement>(layers[0])!;
  const gapBox = gap.getBoundingClientRect();
  gap.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      button: 0,
      clientX: gapBox.left + 1,
      clientY: gapBox.top + 5,
    }),
  );
  await unchanged();
  notes.points = beforeAlign.slice(0, 2).map((d) => d.marks.drop);
  for (const side of [0, 1]) {
    const layer = document.querySelector<HTMLElement>(layers[side]);
    const drop = layer?.querySelector<HTMLElement>(
      'i[data-at="' + beforeAlign[side].marks.drop + '"]',
    );
    check(layer && drop, "missing alignment marker on deck " + side);
    const rect = drop.getBoundingClientRect();
    const x = rect.left + 1,
      y = rect.top + rect.height / 2;
    check(
      layer.contains(document.elementFromPoint(x, y)),
      "cue target covered",
    );
    for (const type of [
      "pointermove",
      "pointerdown",
      "pointerup",
      "pointerleave",
    ])
      layer.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          clientX: x,
          clientY: y,
          button: 0,
        }),
      );
    if (side === 0) {
      await wait(
        () => layer.querySelector("i[data-picked]"),
        "first cue anchored",
      );
      await unchanged();
      await shot("align");
    }
  }
  await wait(
    () => !document.querySelector(".alignTargets"),
    "alignment finished",
  );
  const next = await until(
    "second deck moved",
    (s) => s.view.board.decks[1].pos !== 27 * HZ,
  );
  const [target, moved] = next.view.board.decks;
  const miss = Math.abs(
    (target.marks.drop - target.pos) / 1.04 - (moved.marks.drop - moved.pos),
  );
  notes.alignErrorFrames = miss;
  check(miss <= 1 && target.pos === 30 * HZ, "aligned to the wrong point");
  check(
    next.view.board.decks.every((d) => !d.playing),
    "align started a deck",
  );
  await live(0, "seek", start);
  await until(
    "record with prepared detail",
    (s) => !!s.view.board.decks[0].detail,
  );
  await click("edit0");
  await click("points0");
  await click("new-marker");
  const field = await wait(
    () => document.querySelector<HTMLInputElement>('[data-id="marker-name"]'),
    "point name",
  );
  h.input(field, "Bass returns");
  await click("store-cue");
  (await wait(
    () =>
      Array.from(
        document.querySelectorAll<HTMLElement>('[data-cue^="mine-"]'),
      ).find((n) => n.textContent?.includes("Bass returns")),
    "point in the list",
  ))!.click();
  const chosen = (id: string) =>
    document.querySelector('[data-id="' + id + '"][aria-pressed="true"]');
  await wait(() => chosen("ink-red"), "saved point");
  await click("ink-violet");
  await wait(() => chosen("ink-violet"), "new color");
  await click("marker-more");
  await click("icon-drop");
  notes.styledCue = await wait(savedLook, "cue appearance");
  await wait(
    () =>
      document.querySelector<HTMLElement>(".markerTitle i")?.style.color ===
      "rgb(187, 153, 255)",
    "cue field reflects style",
  );
  await shot("cue");
  await close();
  const recording = await send<string>("start", { replay: true, wav: true });
  await click("play0");
  await until("in playback", (s) => s.view.board.decks[0].playing);
  await sleep(1300);
  await click("play0");
  await send("stop");
  notes.recording = recording;
  await click("play0");
  const playing = await until(
    "playing before eject",
    (s) => s.view.board.decks[0].playing,
  );
  check(!playing.deck_settings.live_eject, "default eject policy");
  await click("eject0");
  await click("cancel-eject-0");
  check((await snap()).view.board.decks[0].playing, "cancel keeps playing");
  await click("eject0");
  await click("confirm-eject-0");
  const after = await until(
    "eject during playback",
    (s) => !s.view.board.decks[0].length,
  );
  check(
    after.view.board.decks[1].id === playing.view.board.decks[1].id,
    "unintended eject",
  );
  await send("deck_setting", { setting: "live_eject", on: false });
  notes.eject =
    "Cancel kept playback running, confirmation cleared only deck 1";
}
