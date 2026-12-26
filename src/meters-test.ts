import { send } from "./api";
import type { harness } from "./trial";
import { meterBands } from "./level-scale";

const filled = new Set(meterBands(true).map((b) => b.color));
/** What a channel meter shows, read back from its pixels. */
export function readMeter(side: string) {
  const canvas = document.querySelector<HTMLCanvasElement>(
    ".channel." + side + " .vu canvas",
  )!;
  const { width, height } = canvas;
  const { data } = canvas
    .getContext("2d")!
    .getImageData(width >> 1, 0, 1, height);
  // Colours from the quiet end up.
  const rows = Array.from({ length: height }, (_, y) => {
    const at = (height - 1 - y) * 4;
    return [data[at], data[at + 1], data[at + 2]];
  });
  const hex = (c: number[]) =>
    "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
  const colors = rows.map(hex);
  const end = colors.findIndex((c) => !filled.has(c));
  const top = colors.findLastIndex((c) => c !== "#323a40");
  return {
    fill: (end < 0 ? height : end) / height,
    peak: (top + 1) / height,
    color: top < 0 ? "none" : "rgb(" + rows[top].join(", ") + ")",
  };
}

export async function testMeters(
  notes: Record<string, unknown>,
  h: typeof harness,
) {
  await send("import");
  const { songs } = await h.lib();
  const decks = [0, 1, 2, 3] as const;
  for (const i of decks) {
    const name = i < 2 ? "Reference.wav" : "Drums.wav";
    const song = songs.find((s) => s.path.endsWith(name));
    if (!song) throw Error("Missing " + name);
    await send("control", {
      change: {
        side: i,
        op: "select",
        id: song.id,
        rev: 1,
        marks: { bpm: i < 2 ? 120 : 174, grid: 0, cue: 0, drop: 192000 },
      },
    });
    await h.until("channel ready", (s) => s.view.board.decks[i].length);
    await h.live(i, "fader", 0);
    await h.live(i, "trim", [1, 2, 1, 0.25][i]);
    await h.live(i, "play");
  }
  const s = await h.until(
    "steady sound",
    (s) =>
      s.view.board.decks[3].pos > 48000 &&
      (s.view.levels.pre_rms?.[0] ?? 0) > 0.6,
  );
  notes.master = s.view.levels.master;
  notes.pre = s.view.levels.pre_fader;
  notes.rms = s.view.levels.pre_rms;
  notes.display = ["a", "b"].map(readMeter);
  const drums = [];
  for (let n = 0; n < 52; n++) {
    drums.push(["c", "d"].map(readMeter));
    await h.sleep(30);
  }
  notes.drums = drums;
  await send("qa_phase", { phase: "levels", set: true });
  await h.wait(
    () => send<boolean>("qa_phase", { phase: "seen-levels" }),
    "levels",
  );
  for (const i of decks) await h.live(i, "pause");
  await h.wait(
    () => ["a", "b", "c", "d"].every((side) => readMeter(side).peak === 0),
    "decay",
  );
}
