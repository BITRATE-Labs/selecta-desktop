import { clock, send } from "./api";
import { measurePaints } from "./motion";
import type { harness } from "./trial";

function check(v: unknown, msg: string): asserts v {
  if (!v) throw Error(msg);
}

async function testReplayKeys(
  bar: HTMLInputElement,
  frames: number,
  h: typeof harness,
) {
  const { until, sleep } = h;
  const phase = document.documentElement.dataset;
  bar.focus({ preventScroll: true });
  phase.scrub = "space-play";
  await until(
    "Space keeps playing past the first half second",
    ({ review }) => review?.playing && review.cursor >= 36_000,
  );
  phase.scrub = "space-pause";
  const paused = await until(
    "Space pauses",
    ({ review }) => review && !review.playing,
  );
  await sleep(140);
  const after = (await h.snap()).review!;
  check(
    !after.playing && after.cursor === paused.review!.cursor,
    "Space repeated",
  );
  check(after.cursor < frames, "Playback ran to the end instead of pausing");
  return after.cursor;
}

export async function testScrub(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { click, input, live, snap, until, wait, sleep } = h;
  const read = async () => (await snap()).review!;
  await send("import");
  const [track] = (await h.lib()).songs;
  check(track.path.endsWith("Calibrate.wav"), "Expected an isolated fixture");
  await h.loadRow(0, track.id);
  await until("prepared", (s) => s.view.board.decks[0].length);
  await send("start", { replay: true, wav: false });
  await live(0, "play");
  for (const gain of [1, 0.6, 0.25, 0.9, 0.5, 0]) {
    await live(0, "fader", gain);
    await sleep(490);
  }
  await live(0, "pause");
  await send("stop");
  const [saved] = await h.takes();
  check(saved.info.replay && !saved.info.wav, "Needed a reconstructed mix");
  await click("takes");
  await click("open-" + saved.name);
  const bar = await wait(
    () => document.querySelector<HTMLInputElement>('[data-id="replay-slider"]'),
    "visible slider",
  );
  const timer = document.querySelector<HTMLElement>(
    '[data-id="replay-clock"]',
  )!;
  const needle = document.querySelector<HTMLElement>(
    '[data-id="replay-needle"]',
  )!;
  const frame = () => new Promise<number>(requestAnimationFrame);
  const needleAt = () =>
    new DOMMatrix(getComputedStyle(needle).transform).e / needle.offsetWidth;
  const before = await read();
  notes.frames = saved.info.frames;
  bar.scrollIntoView({ block: "nearest" });
  const phase = document.documentElement.dataset;
  let inputs = 0;
  bar.addEventListener("input", (e) => {
    if (e.isTrusted) inputs++;
  });
  measurePaints(true);
  phase.scrub = "ready";
  await wait(() => phase.scrub === "held", "native drag");
  await frame();
  await frame();
  const held = await read();
  const target = bar.valueAsNumber;
  notes.drag = {
    inputs,
    target,
    paints: measurePaints(false).length,
    seeks: held.seeks - before.seeks,
  };
  check(
    inputs >= 40 && target > saved.info.frames / 2,
    "Native input did not move the thumb",
  );
  check(
    held.seeks === before.seeks && held.cursor === before.cursor,
    "Queued intermediate seeks",
  );
  check(
    timer.textContent === clock(target, true) &&
      timer.hasAttribute("data-preview"),
    "Clock did not follow",
  );
  check(
    Math.abs(needleAt() - target / saved.info.frames) < 0.0001,
    "Needle lagged",
  );
  await send("qa_phase", { phase: "drag", set: true });
  await wait(
    () => send<boolean>("qa_phase", { phase: "seen-drag" }),
    "drag capture",
  );
  phase.scrub = "release";
  await until("exact frame", (s) => s.review?.cursor === target);
  const after = await read();
  check(
    !after.playing && after.seeks === before.seeks + 1,
    "Extra seek or unexpected playback",
  );
  notes.release = { at: after.cursor, seeks: after.seeks - before.seeks };
  await wait(
    () =>
      timer.textContent === clock(target, true) &&
      !timer.hasAttribute("data-preview"),
    "final display",
  );
  const measured = document.querySelector<HTMLElement>('[data-read="0-4"]');
  await wait(
    () =>
      measured?.textContent === after.inspect.sound.decks[0].fader.toFixed(2),
    "updated fader at release",
  );
  notes.measured = measured?.textContent;
  phase.scrub = "key";
  await until(
    "one-frame keyboard step",
    (s) => s.review?.cursor === target - 1,
  );
  const stepped = await read();
  check(stepped.seeks === after.seeks + 1, "Duplicate key press");
  notes.keyboard = stepped.cursor;

  const pointer = (event: string) =>
    bar.dispatchEvent(
      new PointerEvent(event, {
        pointerId: 22,
        isPrimary: true,
        bubbles: true,
      }),
    );
  pointer("pointerdown");
  input(bar, "2");
  await frame();
  pointer("pointercancel");
  await sleep(170);
  check(
    (await read()).seeks === stepped.seeks &&
      bar.valueAsNumber === stepped.cursor,
    "Cancel sought instead of restoring",
  );
  pointer("pointerdown");
  input(bar, "7200");
  bar.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  input(bar, "14400");
  pointer("pointerup");
  await frame();
  await frame();
  check(
    (await read()).seeks === stepped.seeks &&
      bar.valueAsNumber === stepped.cursor,
    "A cancelled drag continued seeking",
  );
  notes.cancelled = true;
  pointer("pointerdown");
  input(bar, "7200");
  await until("held preview", (s) => s.review?.cursor === 7200);
  pointer("pointerup");
  await sleep(150);
  check(
    (await read()).seeks === stepped.seeks + 1,
    "Release repeated the held preview",
  );
  const chart = document.querySelector<HTMLElement>(".lanes")!;
  const box = chart.getBoundingClientRect();
  const x = Math.floor(box.left + box.width * 0.4);
  chart.dispatchEvent(
    new PointerEvent("pointerdown", {
      pointerId: 22,
      isPrimary: true,
      bubbles: true,
      clientX: x,
    }),
  );
  await until(
    "lane preview",
    (s) =>
      s.review?.cursor ===
      Math.floor(((x - box.left) * saved.info.frames) / box.width),
  );
  pointer("pointercancel");
  await until("cancelled preview", (s) => s.review?.cursor === 7200);

  await send("seek", { at: 0 });
  notes.space = await testReplayKeys(bar, saved.info.frames, h);
  await send("seek", { at: 0 });
  await click("listen");
  await until("playback", (s) => s.review?.playing);
  const start = await read();
  pointer("pointerdown");
  await until("scrub hold", (s) => s.review && !s.review.playing);
  await sleep(160);
  const paused = await read();
  const ticks: number[] = [];
  const painted = new Set<number>();
  measurePaints(true);
  for (let i = 0; i < 50; i++) {
    for (let n = 0; n < 12; n++)
      input(
        bar,
        String(
          Math.floor(
            saved.info.frames * (0.48 + 0.4 * Math.sin((12 * i + n) / 17)),
          ),
        ),
      );
    ticks.push(await frame());
    painted.add(needleAt());
  }
  const renders = measurePaints(false).length;
  const end = await read();
  const destination = bar.valueAsNumber;
  check(
    paused.cursor === end.cursor && end.seeks === start.seeks,
    "Playback changed under thumb",
  );
  check(
    painted.size >= 45 && renders < 10,
    "Too many full redraws or preview lag",
  );
  const releasedAt = performance.now();
  pointer("pointerup");
  const playing = (
    await until(
      "resume at target",
      (s) => s.review?.playing && s.review.seeks > start.seeks,
    )
  ).review!;
  check(
    playing.cursor >= destination && playing.seeks === start.seeks + 1,
    "Playback did not resume correctly",
  );
  notes.burst = {
    changes: 600,
    previews: painted.size,
    renders,
    ms: Math.round(ticks.at(-1)! - ticks[0]),
    target: destination,
    firstObserved: playing.cursor,
    resumedAfterMs: Math.round(performance.now() - releasedAt),
    seeks: playing.seeks - start.seeks,
  };
  await click("listen");
  await testRestart(saved.info.frames, h);
}

async function testRestart(frames: number, h: typeof harness) {
  const { wait, click, until } = h;
  await send("seek", { at: frames - 2400, playing: true });
  await wait(
    () =>
      document.querySelector(".readouts [role=status]")?.textContent ===
      "End of recording",
    "end of recording notice",
  );
  const listen =
    document.querySelector<HTMLButtonElement>('[data-id="listen"]')!;
  check(listen.textContent?.includes("Restart"), "No restart action");
  await click("listen");
  await until(
    "restarted",
    ({ review }) => review?.playing && review.cursor < 48_000,
  );
  await click("listen");
}
