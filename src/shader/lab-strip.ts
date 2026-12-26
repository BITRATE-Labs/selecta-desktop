// A timeline over the lab's picture: what each deck plays, how loud it is, the
// drops ahead, and what the Director does about them. For test renders only.
import { music } from "../stage-music";
import { GROW, type Plan } from "./director";
import { landingsOf } from "./signals";

const BACK = 8,
  AHEAD = 24;
const colours = ["#39dce2", "#ff9853", "#bd9aff", "#61e3a2"];

export function strip() {
  const past: { beat: number; name: string; kind: number }[] = [];
  let clock = 0,
    last = NaN,
    drops = -1,
    hitAt = -99;
  const seen = new Map<number, number>();
  return (
    ctx: CanvasRenderingContext2D,
    t: number,
    plan: Plan,
    count: number,
  ) => {
    const { width: w, height } = ctx.canvas,
      u = height / 1080,
      left = 210 * u,
      lane = 62 * u;
    const bpm = music.decks[music.lead]?.v?.bpm || 174;
    clock += Number.isFinite(last) ? ((t - last) * bpm) / 60000 : 0;
    last = t;
    if (drops >= 0 && count > drops) hitAt = clock;
    drops = count;
    const kind = plan.from ? plan.kind : 0;
    if (past.at(-1)?.name !== plan.scene || past.at(-1)?.kind !== kind)
      past.push({ beat: clock, name: plan.scene, kind });
    // Decks that play, the ones heard lately first.
    music.decks.forEach((d, i) => d.audible > 0.1 && seen.set(i, clock));
    const rows = music.decks
      .map((d, i) => ({ d, i, at: seen.get(i) ?? -99 }))
      .filter(({ d }) => d.on && d.v?.playing)
      .sort((a, b) => b.at - a.at || a.i - b.i)
      .slice(0, 3)
      .sort((a, b) => a.i - b.i);
    const high = 44 * u + lane * 2.2 + (rows.length > 2 ? lane : 0),
      top = height - high - 14 * u;
    const x = (beats: number) =>
      left + ((beats + BACK) / (BACK + AHEAD)) * (w - left - 20 * u);
    ctx.save();
    ctx.fillStyle = "rgba(6,8,14,.86)";
    ctx.fillRect(10 * u, top, w - 20 * u, high);
    ctx.textBaseline = "middle";
    const say = (
      text: string,
      at: number,
      y: number,
      size = 20,
      ink = "#fff",
    ) => {
      ctx.font = `600 ${size * u}px "Segoe UI", sans-serif`;
      ctx.fillStyle = ink;
      ctx.fillText(text, at, y);
    };
    // The picture: what was on, what is on, and what is opening.
    say("PICTURE", 24 * u, top + 22 * u, 17, "#9fb0c4");
    past.forEach((p, n) => {
      const from = Math.max(-BACK, p.beat - clock),
        to = (past[n + 1]?.beat ?? clock) - clock;
      if (to <= -BACK) return;
      ctx.fillStyle =
        p.kind === GROW ? "#8a5a12" : p.kind ? "#6b3fa0" : "#27405c";
      ctx.fillRect(x(from), top + 8 * u, x(to) - x(from) - 2 * u, 28 * u);
      if (to - from > 3)
        say(
          p.kind === GROW ? "opening " + p.name : p.name,
          x(from) + 6 * u,
          top + 22 * u,
          17,
        );
    });
    rows.forEach(({ d, i }, n) => {
      const v = d.v!,
        y = top + 44 * u + (n + 0.5) * lane;
      const up = Math.min(1, v.fader ?? v.raw ?? v.level);
      ctx.globalAlpha = 0.3 + 0.7 * d.audible;
      say(`DECK ${i + 1}`, 24 * u, y, 20, colours[i % 4]);
      ctx.fillStyle = "#ffffff30";
      ctx.fillRect(120 * u, y - 22 * u, 14 * u, 44 * u);
      ctx.fillStyle = colours[i % 4];
      ctx.fillRect(120 * u, y + (22 - 44 * up) * u, 14 * u, 44 * up * u);
      say(v.fader === undefined ? "level" : "fader", 142 * u, y, 16, "#9fb0c4");
      if (!v.bins) return;
      const n4 = v.bins.length >> 2;
      for (let px = left; px < w - 20 * u; px += 2) {
        const b =
          d.beats + ((px - left) / (w - left - 20 * u)) * (BACK + AHEAD) - BACK;
        const at = Math.floor(((v.grid + b * v.beat) / v.length) * n4) * 4;
        if (at < 0 || at >= v.bins.length) continue;
        const low = (v.bins[at + 1] / 255) ** 2 * 0.95 * lane;
        const all = (v.bins[at] / 255) * 0.42 * lane;
        ctx.fillStyle = colours[i % 4] + "66";
        ctx.fillRect(px, y - all, 2, all * 2);
        ctx.fillStyle = colours[i % 4];
        ctx.fillRect(px, y - low, 2, low * 2);
      }
      ctx.globalAlpha = 1;
      const bin = v.length / n4;
      const list = [...landingsOf(v.bins, v.beat / bin, v.grid / bin)];
      if (v.drop > 0) list.push(Math.round((v.drop - v.grid) / v.beat));
      for (const L of list) {
        const off = L - d.beats;
        if (off < -BACK || off > AHEAD) continue;
        ctx.fillStyle = "#fff";
        ctx.fillRect(x(off) - 2 * u, y - lane * 0.5, 4 * u, lane);
        say("DROP", x(off) + 7 * u, y - lane * 0.3, 17);
        // Where its scene would start to open.
        if (plan.kind === GROW && plan.from && off > 0 && d.audible > 0.3) {
          ctx.fillStyle = "#ffb02e";
          ctx.fillRect(x(0), top + 8 * u, x(off) - x(0), 28 * u);
          say(
            `opens on the drop in ${off.toFixed(0)}`,
            x(0) + 8 * u,
            top + 22 * u,
            17,
            "#201300",
          );
        }
      }
    });
    ctx.fillStyle = clock - hitAt < 1 ? "#ff3b5c" : "#fff";
    const thick = clock - hitAt < 1 ? 8 : 3;
    ctx.fillRect(x(0) - (thick / 2) * u, top, thick * u, high);
    ctx.restore();
  };
}
