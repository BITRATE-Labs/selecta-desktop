import { send } from "./api";
import type { harness } from "./trial";

export async function testMeters(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  await send("import");
  const song = (await h.lib()).songs.find((s) =>
    s.path.endsWith("Reference.wav"),
  );
  if (!song) throw Error("Missing reference");
  for (const i of [0, 1] as const) {
    await send("control", {
      change: {
        side: i,
        op: "select",
        id: song.id,
        rev: 1,
        marks: { bpm: 120, grid: 0, cue: 0, drop: 192000 },
      },
    });
    await h.until("channel ready", (s) => s.view.board.decks[i].length);
    await h.live(i, "fader", 0);
    await h.live(i, "trim", i + 1);
    await h.live(i, "play");
  }
  const s = await h.until(
    "steady sound",
    (s) =>
      s.view.board.decks[1].pos > 48000 &&
      (s.view.levels.pre_rms?.[0] ?? 0) > 0.6,
  );
  notes.master = s.view.levels.master;
  notes.pre = s.view.levels.pre_fader;
  notes.rms = s.view.levels.pre_rms;
  notes.display = ["a", "b"].map((side) => {
    const el = document.querySelector<HTMLElement>(
      ".channel." + side + " .vu",
    )!;
    const marker = el.querySelector<HTMLElement>(".peakMark")!;
    const h = el.getBoundingClientRect().height;
    return {
      fill: 1 - el.querySelector("b")!.getBoundingClientRect().height / h,
      peak:
        1 -
        (marker.getBoundingClientRect().top - el.getBoundingClientRect().top) /
          h,
      color: getComputedStyle(marker).color,
    };
  });
  await send("qa_phase", { phase: "levels", set: true });
  await h.wait(
    () => send<boolean>("qa_phase", { phase: "seen-levels" }),
    "levels",
  );
  for (const i of [0, 1] as const) await h.live(i, "pause");
  await h.wait(
    () =>
      [
        ...document.querySelectorAll<HTMLElement>(".channel .vu .peakMark"),
      ].every(
        (el) =>
          el.getBoundingClientRect().top >=
          el.parentElement!.getBoundingClientRect().bottom - 0.05,
      ),
    "decay",
  );
}
