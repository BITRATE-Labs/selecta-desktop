import { bpm, send, defaultSides as sides } from "./api";
import type { harness } from "./trial";

export function measureRails() {
  const rows = (selector: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(selector), (el) => {
      const area = el.querySelector<HTMLInputElement>("input")!;
      const box = (k: string) => el.querySelector(k)!.getBoundingClientRect();
      const cap = box(".cap"),
        track = box(".track"),
        target = area.getBoundingClientRect();
      const misses = [0.02, 0.25, 0.5, 0.75, 0.98].filter(
        (f) =>
          document.elementFromPoint(
            target.x + target.width / 2,
            target.y + target.height * f,
          ) !== area,
      );
      const fill =
        (Number(area.value) - Number(area.min)) /
        (Number(area.max) - Number(area.min));
      const expected = el.classList.contains("pitch") ? fill : 1 - fill;
      const offset = Math.abs(
        cap.top + cap.height / 2 - (track.top + expected * track.height),
      );
      return {
        signal: el.dataset.signal,
        travel: +track.height.toFixed(2),
        start: track.top,
        target: [target.width, target.height],
        offset,
        misses,
      };
    });
  return {
    channel: rows(".channelGain .rail"),
    tempo: rows(".tempoRail .rail"),
  };
}

export async function measureFaders(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, lib, loadRow, until, sleep, live, wait } = h;
  const data = await lib();
  await click("demo");
  for (const i of [2, 3] as const) await loadRow(i, data.demos[i]);
  await until("all ready", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.length),
  );
  for (const i of sides) {
    await live(i, "fader", [1, 0.68, 0, 0.44][i]);
    await live(i, "pitch", [0, 1, -5.5, 2.4][i]);
  }
  await send("phones", { side: 2, op: "cue" });
  for (const i of [0, 1] as const) await live(i, "play");
  // Include the longest range label in every compact and high-DPI capture.
  await live(3, "range", 100);
  const results: Record<string, unknown> = {};
  notes.results = results;
  for (const [width, height, dpi] of [
    [1700, 1125, 125],
    [1280, 720, 100],
    [1920, 1080, 100],
    [1920, 1080, 125],
    [1920, 1080, 150],
    [2560, 1440, 125],
    [3840, 2160, 150],
    [3840, 2160, 200],
  ]) {
    const id = [width, height, dpi].join("-");
    await send("qa_screen", { width, height, scale: dpi / 100 });
    await sleep(400);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const items = document.querySelectorAll('[data-pane="0"] .song');
    const crate = document
      .querySelector('[data-pane="0"] .songs')!
      .getBoundingClientRect();
    const visible = Array.from(items).filter((row) => {
      const r = row.getBoundingClientRect();
      return r.top >= crate.top && r.bottom <= crate.bottom + 1;
    }).length;
    results[id] = { ...measureRails(), visible, layout: h.layoutCheck() };
    await send("qa_phase", { phase: id, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + id }),
      "image " + id,
      32000,
    );
  }
  await live(3, "range", 6);
  await until("default range", (s) => s.view.board.decks[3].range === 6);
  const moves: string[] = [];
  notes.moves = moves;
  const rail = (i: number, op: string) =>
    document.querySelector<HTMLInputElement>(
      '[data-signal="' + i + "." + op + '"] input',
    )!;
  const check = async (i: number, op: "pitch" | "fader", target: number) => {
    const name = [i + 1, op, target].join(" ");
    const actual = await until(
      name,
      (s) => Math.abs(s.view.board.decks[i][op] - target) < 0.00001,
    );
    await wait(
      () => Math.abs(Number(rail(i, op).value) - target) < 0.00001,
      name + " screen",
    );
    const m = measureRails();
    if (
      [...m.channel, ...m.tempo].some((r) => r.misses.length || r.offset >= 1)
    )
      throw Error("misaligned cap after " + name);
    moves.push(name);
    return actual.view.board;
  };
  for (const i of sides) {
    for (const op of ["fader", "pitch"] as const) {
      const el = rail(i, op);
      for (const n of op === "pitch" ? [-6, 0, 6, 0.01] : [0, 0.5, 1, 0.27]) {
        h.input(el, String(n));
        await check(i, op, n);
      }
      el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await check(i, op, op === "pitch" ? 0 : 1);
    }
  }
  // The app owns the fine drag. Supply pointer capture in the test because
  // WebView2 only grants native capture to physical or injected pointers.
  const tempo = rail(1, "pitch");
  let capture = -1;
  const real = [tempo.setPointerCapture, tempo.hasPointerCapture] as const;
  tempo.setPointerCapture = (id) => {
    capture = id;
  };
  tempo.hasPointerCapture = (id) => capture === id;
  const drag = (type: string, clientY: number) =>
    tempo.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        button: 0,
        shiftKey: true,
        pointerId: 42,
        clientY,
      }),
    );
  try {
    if (drag("pointerdown", 200))
      throw Error("Fine drag did not suppress the native slider");
    drag("pointermove", 201);
    await check(1, "pitch", 0.01);
    drag("pointermove", 197);
    await check(1, "pitch", -0.03);
    drag("lostpointercapture", 197);
  } finally {
    [tempo.setPointerCapture, tempo.hasPointerCapture] = real;
  }
  await click("sync1");
  const first = (await until("sync on", (s) => s.view.board.decks[1].sync)).view
    .board;
  const range = document.querySelector<HTMLSelectElement>(
    '[data-midi="b.range"]',
  )!;
  range.value = "100";
  range.dispatchEvent(new Event("change", { bubbles: true }));
  await wait(() => tempo.max === "100", "wide range displayed");
  h.input(tempo, "100");
  const parked = await check(1, "pitch", 100);
  range.value = "6";
  range.dispatchEvent(new Event("change", { bubbles: true }));
  const narrow = await check(1, "pitch", 6);
  range.value = "12";
  range.dispatchEvent(new Event("change", { bubbles: true }));
  await wait(() => tempo.max === "12", "wider range displayed");
  const restored = await check(1, "pitch", 6);
  h.input(tempo, "-6.5");
  const negative = await check(1, "pitch", -6.5);
  range.value = "6";
  range.dispatchEvent(new Event("change", { bubbles: true }));
  const lower = await check(1, "pitch", -6);
  notes.synced = [first, parked, narrow, restored, negative, lower].map((b) =>
    bpm(b, 1),
  );
  if (new Set(notes.synced as number[]).size !== 1)
    throw Error("Parked fader changed BPM");
}
