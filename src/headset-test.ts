import { send, defaultSides as sides } from "./api";
import type { MonitorStatus } from "./headset";
import type { harness } from "./trial";
function check(b: unknown, message: string): asserts b {
  if (!b) throw Error(message);
}
const el = <T extends HTMLElement>(id: string) =>
  document.querySelector<T>('[data-id="' + id + '"]')!;
const status = () => send<MonitorStatus>("headset_state");
async function positionPair(h: typeof harness) {
  const { click, wait, sleep } = h;
  const select = (id: string, value: string) => {
    const node = el<HTMLSelectElement>("monitor-" + id);
    node.value = value;
    node.dispatchEvent(new Event("change", { bubbles: true }));
  };
  select("pair", "1");
  await sleep(90);
  select("beats", "8");
  await click("monitor-large");
  await click("monitor-place");
  el("monitor-window").dispatchEvent(
    new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
  );
  await wait(
    () => el<HTMLInputElement>("monitor-offset").value === "0.05",
    "move the headset panel right",
  );
  await click("monitor-place");
  h.input(el<HTMLInputElement>("monitor-width"), "1.72");
  await sleep(120);
  h.input(el<HTMLInputElement>("monitor-height"), "0.11");
  await sleep(120);
  check(
    (await status()).pose_count === 1,
    "moving a slider recentered display",
  );
  await click("monitor-center");
  await wait(
    async () => (await status()).pose_count === 2,
    "deliberate recenter",
  );
  check(
    el<HTMLInputElement>("monitor-offset").value === "0" &&
      el<HTMLInputElement>("monitor-height").value === "0.11" &&
      el<HTMLInputElement>("monitor-width").value === "1.72",
    "recentering changed the size or height",
  );
}

async function checkShutdown(h: typeof harness, open: () => Promise<void>) {
  const { click, wait, sleep } = h;
  await click("monitor-done");
  const hidden = await status();
  await sleep(490);
  const active = await status();
  check(
    active.active &&
      active.frames - hidden.frames >= 3 &&
      active.pose_count === 2,
    "lost overlay on close",
  );
  await open();
  check(
    el<HTMLSelectElement>("monitor-pair").value === "1" &&
      el<HTMLInputElement>("monitor-large").checked,
    "lost preferences",
  );
  await click("monitor-switch");
  await wait(async () => !(await status()).requested, "overlay off");
  await click("monitor-done");
  await sleep(250);
  const stopped = await status();
  await sleep(240);
  check(
    !stopped.active &&
      !stopped.requested &&
      stopped.frames === (await status()).frames,
    "idle redraw",
  );
  return stopped;
}

export async function monitorTest(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { snap, click, wait, sleep, until, live } = h;
  async function photo(id: string) {
    await sleep(210);
    await send("qa_phase", { phase: id, set: true });
    await wait(
      () => send<boolean>("qa_phase", { phase: "seen-" + id }),
      id,
      24000,
    );
  }
  async function open() {
    await click("menu-View");
    await click("headset-display");
    await wait(() => el("monitor-frame")?.dataset.frame, "native RGBA preview");
  }
  const initial = await status();
  check(!initial.active && !initial.frames, "automatic start");
  const crate = await h.lib();
  await photo("empty");
  await click("demo");
  for (const i of [2, 3] as const) await h.loadRow(i, crate.demos[i]);
  await until("decks ready", (s) =>
    s.view.board.decks
      .slice(0, 4)
      .every((d, i) => d.length && d.id === crate.demos[i]),
  );
  for (const i of sides) {
    await live(i, "seek", i < 2 ? 1136000 : 535000);
    await live(i, "fader", [0.87, 0.53, 0, 0.56][i]);
  }
  await send("phones", { side: 2, op: "cue" });
  notes.take = await send<string>("start", { replay: true, wav: true });
  for (const i of [0, 1, 2] as const) await live(i, "play");
  await until("playing", (s) =>
    s.view.board.decks.slice(0, 3).every((d) => d.playing),
  );
  h.input(
    document.querySelector<HTMLInputElement>(
      '[data-pane="0"] input[aria-label="Target BPM"]',
    )!,
    "174",
  );
  await wait(
    () => document.querySelector('select[aria-label="BPM tolerance"]'),
    "tempo range",
  );
  check(
    !document.querySelector(".stacked .zoom") &&
      document.querySelector("footer .zoom"),
    "zoom obscures waveform",
  );
  await photo("desk");
  await open();
  const preview = await status();
  check(
    preview.frames && !preview.requested && !preview.active,
    "opened headset without pressing Show",
  );
  const pixels = () => {
    const img = el<HTMLCanvasElement>("monitor-frame")
      .getContext("2d")!
      .getImageData(0, 0, 1536, 864);
    const words = new Uint32Array(img.data.buffer);
    const colors = new Set(words);
    check(
      colors.size > 25 && words.every((p) => p >>> 24 === 255),
      "incomplete or transparent HUD",
    );
    return colors.size;
  };
  notes.previewColors = pixels();
  await click("monitor-switch");
  const shown = await wait(async () => {
    const current = await status();
    if (current.error) throw Error(current.error);
    return current.active ? current : null;
  }, "software adapter readback");
  check(shown.simulated && shown.pose_count === 1, "isolated graphics path");
  notes.graphics = shown;
  await wait(
    () => el<HTMLButtonElement>("monitor-center")?.matches(":enabled"),
    "overlay controls",
  );
  await photo("monitor");
  await click("monitor-expand");
  await sleep(1830);
  await photo("headset");
  const before = await status(),
    start = (await snap()).view.at;
  const t = performance.now();
  while (performance.now() - t < 1100) {
    Math.sin(performance.now());
  }
  const stall = performance.now() - t;
  const after = await status(),
    end = (await snap()).view.at;
  notes.stall = {
    ms: stall,
    draws: after.frames - before.frames,
    audioFrames: end - start,
  };
  check(
    after.frames - before.frames > 8 && end - start > 46000,
    "audio or monitor stalled with window",
  );
  check(after.pose_count === shown.pose_count, "display drift");
  await sleep(100);
  el("monitor-frame").dispatchEvent(
    new PointerEvent("pointermove", { bubbles: true }),
  );
  await click("monitor-expand");
  await positionPair(h);
  notes.pairColors = pixels();
  await click("monitor-expand");
  await sleep(1880);
  await photo("pair");
  const expand = el("monitor-expand");
  expand.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  await wait(
    () => !document.querySelector(".headsetPanel.wide"),
    "leave fill view",
  );
  notes.last = await checkShutdown(h, open);
  const s = await snap();
  notes.late = s.late;
  check(
    !s.late &&
      s.view.board.decks
        .slice(0, 4)
        .every((d, i) => d.starts === Number(i < 3)),
    "changed transport",
  );
  await send("stop");
}
