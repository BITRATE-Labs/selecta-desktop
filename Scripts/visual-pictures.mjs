// The pictures on the tiles in Visuals: each scene at its best moment, over
// music made up here. They are packed with the app.
//   node Scripts/visual-pictures.mjs [scene ...]     all, or the ones named
//   node Scripts/visual-pictures.mjs --sheet [scene] seven moments to choose
//   from, in work/pictures
import fs from "node:fs";
import path from "node:path";
import { openLab } from "./shader-lab.mjs";

/** Where in the music each is at its best, in beats. 32 is the drop. */
const best = {
  glitch: 38.6,
  ink: 45.1,
  lens: 34.6,
  liquid: 38.6,
  logo: 34.6,
  orrery: 72.1,
  star: 72.1,
  terrain: 38.6,
  tunnel: 34.6,
  undertow: 34.6,
};
/** Pictures of the Stage page in rehearsal, its address and where to look.
 * laptop-window.webp is Selecta's own window over Tests/fake-desk.mjs. */
const pages = {
  show: ["preset=simple", 0, 0, 1280, 720],
  "laptop-dj": ["preset=orbit&laptop=dj", 0, 786, 512, 288],
  "laptop-vj": ["preset=orbit&laptop=vj", 0, 786, 512, 288],
  "laptop-dj-vj": ["preset=orbit&laptop=dj|vj", 0, 786, 512, 288],
  "laptop-track": ["preset=orbit&cards=1", 0, 786, 512, 288],
};
/** Runs in the lab's page. */
async function look(query, x, y, w, h) {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:1920px;height:1080px";
  frame.src = "/stage.html?demo=1&limit=0&" + query;
  document.body.append(frame);
  await new Promise((done) => setTimeout(done, 15000));
  const to = document.createElement("canvas");
  [to.width, to.height] = [512, 288];
  const ctx = to.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  const from = frame.contentDocument.querySelector("canvas");
  ctx.drawImage(from, x, y, w, h, 0, 0, 512, 288);
  frame.remove();
  return to.toDataURL("image/webp", 0.82);
}
const root = path.join(import.meta.dirname, "..");
const beat = 60000 / 174;

/** A breakdown of 32 beats, a drop, and 64 beats of drums and bass, as a slice
 * for the lab. */
export function made() {
  const at = (b) => {
    const bar = ((b % 4) + 4) % 4,
      full = b >= 32,
      since = (x, every) => (((b - x) % every) + every) % every;
    const kick = full ? Math.exp(-4 * Math.min(bar, since(2.5, 4))) : 0;
    const snare = full || b > 24 ? Math.exp(-5 * since(1, 2)) : 0;
    const hat = Math.exp(-7 * since(0, 0.5)) * (full ? 1 : 0.5);
    const bass = full ? 0.5 + 0.3 * Math.sin(b * 2.1) * Math.sin(b * 0.7) : 0;
    const pad = full ? 0.35 : 0.5 + 0.15 * Math.sin(b / 3);
    return { kick, snare, hat, bass, pad };
  };
  const db = (x) => Math.round((20 * Math.log10(x + 1e-3) - 6) * 10) / 10;
  /** How loud a pitch is, x from 0 (30 Hz) to 1 (16 kHz). */
  const tone = ({ kick, snare, hat, bass, pad }, x, b) => {
    const near = (at, wide) => Math.exp(-(((x - at) / wide) ** 2));
    const notes = 0.5 + 0.5 * Math.sin(x * 70 + Math.floor(b / 2) * 1.7);
    return (
      Math.max(kick, bass) * near(0.08, 0.1) +
      bass * 0.4 * notes * near(0.25, 0.12) +
      snare * 0.7 * near(0.45, 0.22) +
      pad * 0.35 * notes * near(0.5, 0.25) +
      hat * 0.4 * near(0.88, 0.14)
    );
  };
  const packets = [];
  for (let i = -30; i < 96 * 11; i++) {
    const t = (i * 1000) / 30,
      b = t / beat,
      now = at(b);
    const wave = Array.from({ length: 256 }, (_, n) =>
      Math.round(
        90 * Math.max(now.kick, now.bass) * Math.sin(n / 20 + b * 40) +
          30 * now.pad * Math.sin(n / 5 + b * 9) +
          25 * (now.snare + now.hat) * Math.sin(n * n * 1.3),
      ),
    ).map((v) => Math.max(-127, Math.min(127, v)));
    const deck = (id) => ({
      ...{ id, rev: 1, length: id ? 96 * beat * 48 : 0 },
      ...{ pos: id ? Math.max(0, t * 48) : 0, playing: !!id },
      ...{ level: id ? 0.8 : 0, bpm: 174, beat: beat * 48, grid: 0, cue: 0 },
      ...{ drop: id ? 32 * beat * 48 : 0 },
      ...{ loop_in: 0, loop_out: 0 },
    });
    packets.push({
      ...{ t, master: 0.6, cross: 0, decks: [deck("made"), deck("")] },
      spectrum: Array.from({ length: 30 }, (_, n) => db(tone(now, n / 29, b))),
      sound: {
        fine: Array.from({ length: 64 }, (_, n) => db(tone(now, n / 63, b))),
        hops: [0, 1, 2].map((k) => {
          const then = at(b + (k * 10.7) / beat);
          return Array.from({ length: 8 }, (_, n) =>
            db(tone(then, (n + 0.4) / 7.5, b)),
          );
        }),
        wave,
      },
    });
  }
  const bins = Buffer.alloc(96 * 48 * 4);
  for (let i = 0; i < 96 * 48; i++) {
    const { kick, snare, hat, bass, pad } = at(i / 48);
    const bands = [Math.max(kick, bass), Math.max(snare, pad * 0.6), hat];
    [Math.max(...bands), ...bands].forEach(
      (v, n) => (bins[i * 4 + n] = 255 * v),
    );
  }
  return {
    ...{ start: 0, seconds: (96 * beat) / 1000, packets },
    ...{ bins: { made: bins.toString("base64") } },
    truth: { kick: [], snare: [], covered: 0 },
  };
}

async function main() {
  const args = process.argv.slice(2),
    sheet = args[0] === "--sheet";
  if (sheet) args.shift();
  const slice = path.join(root, "work/slices/made");
  fs.mkdirSync(slice, { recursive: true });
  fs.writeFileSync(path.join(slice, "slice.json"), JSON.stringify(made()));
  const out = path.join(root, sheet ? "work/pictures" : "src/shader/pictures");
  fs.mkdirSync(out, { recursive: true });
  const lab = await openLab();
  const keep = (name, url) => {
    const file = path.join(out, name + ".webp");
    fs.writeFileSync(file, Buffer.from(url.split(",")[1], "base64"));
    console.log(name, fs.statSync(file).size);
  };
  try {
    for (const [name, [query, ...box]] of Object.entries(pages))
      if (!sheet && (!args.length || args.includes(name)))
        keep(
          name,
          await lab.run(`(${look})(...${JSON.stringify([query, ...box])})`),
        );
    const scenes = (await lab.run("lab.scenes()")).filter(
      (id) => !args.length || args.includes(id),
    );
    for (const id of scenes) {
      const moments = sheet
        ? [24, 33, 34.6, 38.6, 41, 45.1, 52.6]
        : [best[id] ?? 40.1];
      const urls = await lab.run(
        `lab.stills(${JSON.stringify(id)}, "made", ${JSON.stringify(moments.map((b) => (b * beat) / 1000))})`,
      );
      urls.forEach((url, i) => keep(id + (sheet ? "-" + moments[i] : ""), url));
    }
  } finally {
    await lab.close();
  }
}
if (import.meta.main) await main();
