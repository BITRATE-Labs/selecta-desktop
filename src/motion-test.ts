import { send, defaultSides as sides, type Side } from "./api";
import type { harness } from "./trial";
import { traceWaves } from "./wave-screen";
import { measureMotion, measurePaints, current } from "./motion";
import { now } from "./transport-view";
export async function runMotion(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  const { sleep, lib, until, live, snap } = h;
  const music = await lib();
  const heavy = await send<boolean>("qa_workload");
  const pressure = heavy ? await import("./pressure-test") : null;
  await send("qa_screen", { width: 1920, height: 1080, scale: 1.25 });
  for (const side of sides) {
    const t = music.songs.find((s) => s.id === music.demos[side])!;
    await send("control", {
      change: { side, id: t.id, marks: t.marks, rev: 1, op: "select" },
    });
  }
  await until("load four", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.length),
  );
  for (const side of sides) {
    await live(side, "seek", 48000 * 5);
    await live(side, "fader", 0.38);
  }
  notes.take = await send("start", { replay: true, wav: true });
  for (const side of sides) await live(side, "play");
  await until("play", (s) =>
    s.view.board.decks.slice(0, 4).every((d) => d.playing),
  );
  await sleep(700);
  const screen: number[] = [];
  const callbacks: number[] = [];
  const commits: number[][] = [];
  const framesOverBudget: object[] = [];
  const mutations: Record<string, number> = {};
  const onCommit = new MutationObserver((entries) => {
    const t = now();
    for (const r of entries) {
      const id = r.attributeName || r.type;
      mutations[id] = (mutations[id] ?? 0) + 1;
    }
    if (
      entries.some(
        (r) =>
          r.target instanceof HTMLElement &&
          r.target.classList.contains("rail"),
      ) ||
      entries.length > 15
    ) {
      const start = now();
      // Force deferred layout in this lab only, to separate it from JS.
      const height = document.body.offsetHeight;
      commits.push([t, entries.length, start - t, now() - start, height]);
    }
  });
  onCommit.observe(document.querySelector("main")!, {
    attributes: true,
    subtree: true,
    characterData: true,
    childList: true,
  });
  const longFrames = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      framesOverBudget.push(entry.toJSON());
  });
  if (PerformanceObserver.supportedEntryTypes.includes("long-animation-frame"))
    longFrames.observe({ type: "long-animation-frame" });
  const phases: Record<string, [number, number]> = {};
  let id = 0;
  function see(at: number) {
    screen.push(performance.timeOrigin + at);
    callbacks.push(now());
    id = requestAnimationFrame(see);
  }
  id = requestAnimationFrame(see);
  await traceWaves(true);
  measureMotion(true);
  measurePaints(true);
  const tasks: number[][] = [];
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries())
      tasks.push([performance.timeOrigin + entry.startTime, entry.duration]);
  });
  if (PerformanceObserver.supportedEntryTypes.includes("longtask"))
    observer.observe({ type: "longtask" });
  const phase = async (name: string, work: () => Promise<void>) => {
    const start = now();
    await work();
    phases[name] = [start, now()];
  };
  await send("qa_blocks");
  const finishGraphics = pressure ? await pressure.graphics() : null;
  await phase("steady", () => sleep(3100));
  await send("qa_stall", { ms: 1600 });
  const stalls: number[][] = [];
  await phase("window", async () => {
    for (let k = 0; k < 5; k++) {
      const a = now();
      while (now() - a < 96) {
        /* Deliberate main-thread stall. */
      }
      stalls.push([a, now()]);
      await sleep(180);
    }
  });
  const writes: number[][] = [];
  await phase("sliders", async () => {
    for (let k = 0; k < 95; k++) {
      const a = now();
      await send("control", {
        change: {
          side: 1,
          id: music.demos[1],
          rev: 1,
          op: "fader",
          value: (k % 24) / 24,
        },
      });
      writes.push([a, now()]);
      await sleep(13);
    }
  });
  await send("qa_screen", { width: 3840, height: 2160, scale: 1.5 });
  await sleep(640);
  await phase("large", () => sleep(2700));
  if (pressure)
    await phase("browse", () => pressure.searchWhilePlaying(h, notes));
  await phase("swap", async () => {
    const changes: { id: string; bytes: number; ms: number }[] = [];
    const choices = music.songs
      .filter((s) => !music.demos.slice(0, 4).includes(s.id))
      .slice(0, 4);
    if (choices.length !== 4) throw Error("Need four more practice tracks");
    for (let n = 0; n < 2; n++) {
      const pair = [2, 3] as const;
      for (const side of pair) await live(side, "pause");
      const start = now();
      await Promise.all(
        pair.map(async (side) => {
          const t = choices[2 * n + side - 2];
          await send("control", {
            change: {
              side,
              id: t.id,
              marks: t.marks,
              rev: n + 2,
              op: "select",
            },
          });
          const count = await h.wait(
            () => {
              const selector =
                '.wave[data-loaded-id="' + t.id + '"][data-bins]';
              const waves = document.querySelectorAll<HTMLElement>(selector);
              if (waves.length < 2) return 0;
              return Number(waves[0].dataset.bins);
            },
            "replacement waveform",
            12000,
          );
          await live(side, "play");
          changes.push({ id: t.id, bytes: 4 * count, ms: now() - start });
        }),
      );
      await sleep(570);
    }
    notes.replacements = changes;
  });
  // Leave the graphics workload running through both device capture
  // flushes in the three-process test, including slower disk runs.
  if (pressure) await phase("sustain", () => sleep(10000));
  const before = await snap();
  const frames = await traceWaves(false);
  const replies = measureMotion(false);
  const renders = measurePaints(false);
  notes.blocks = await send("qa_blocks");
  if (finishGraphics) notes.graphics = await finishGraphics();
  observer.disconnect();
  longFrames.disconnect();
  onCommit.disconnect();
  cancelAnimationFrame(id);
  Object.assign(notes, {
    screen,
    callbacks,
    commits,
    framesOverBudget,
    mutations,
    phases,
    stalls,
    writes,
    frames,
    replies,
    tasks,
    renders,
    before: before.view.at,
    late: before.late,
  });
  if (!frames.length) throw Error("Waveform worker missing");
  async function pause(side: Side) {
    const start = now();
    await live(side, "pause");
    await h.wait(() => current()?.decks[side].speed === 0, "fast pause");
    return now() - start;
  }
  notes.paused = await pause(0);
  const done = await snap();
  const head = current()?.decks[0];
  if (!head || head.pos !== done.view.board.decks[0].pos)
    throw Error("Pause did not land");
  notes.stop = [head.pos, done.view.board.decks[0].pos];
  await live(0, "seek", 700001);
  await h.wait(() => current()?.decks[0].pos === 700001, "jump to beat");
  await live(0, "loop", 1);
  await live(0, "play");
  await sleep(1660);
  const loop = current()?.decks[0];
  if (
    !loop ||
    !(
      loop.loop_out > loop.loop_in &&
      loop.pos >= loop.loop_in &&
      loop.pos < loop.loop_out
    )
  )
    throw Error("Loop did not wrap");
  notes.looped = true;
  for (const side of sides) await live(side, "pause");
  await send("stop");
  await sleep(680);
}
