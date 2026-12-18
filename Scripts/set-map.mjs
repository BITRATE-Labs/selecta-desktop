// A local example of reading SelectaTool's verified overlap output from a set.
import { buildRoot } from "./release-path.mjs";
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const out = path.resolve(process.argv[2] || buildRoot);
const folder = path.join(out, "Evidence", "LocalTool");
const read = (p) => JSON.parse(fs.readFileSync(p, "utf8"));
const q = read(path.join(folder, "shared-query.json"));
const checked = read(path.join(folder, "shared-positions.json"));
const crate = read(path.join(out, "Selecta", "Crate", "crate.json"));
const rate = q.frames_per_second,
  finish = q.info.frames,
  pin = q.review.favorite;
assert(
  checked.ok &&
    q.info.actor === "dj-2" &&
    rate === 48000 &&
    q.doubles.length === checked.pairIntervals,
);
const active = q.doubles.filter((d) => d.start <= pin && d.end > pin);
assert.equal(active.length, 1);
const saved = active[0];
assert.equal(saved.start, pin);
assert.deepEqual(saved.decks, [1, 2]);
const hues = ["#50d8e0", "#fa9d5a", "#c5a3ff", "#57d59e"];
const songs = new Map(
  crate.map(({ id, title }, i) => [id, { title, hue: hues[i] }]),
);
const ink = "#f4f7fb",
  grey = "#adbbce",
  dim = "#354052",
  gold = "#ffd17b";
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const two = (n) => String(n).padStart(2, "0");
const time = (f, precise = false) => {
  const ms = Math.round((f * 1000) / rate);
  const full = precise ? ms : Math.round(ms / 1000) * 1000;
  return (
    two(Math.floor(full / 60000)) +
    ":" +
    two(Math.floor(full / 1000) % 60) +
    (precise ? "." + String(full % 1000).padStart(3, "0") : "")
  );
};
const summary = new Map();
const table = [
  [
    "start_48000",
    "end_exclusive",
    "take_start",
    "take_end",
    "seconds",
    "contains_favorite",
    ...[1, 2].flatMap((n) =>
      [
        "deck",
        "edit",
        "title",
        "source_frame",
        "bar",
        "beat",
        "beats_from_drop",
      ].map((s) => s + "_" + n),
    ),
  ],
];
for (const d of q.doubles) {
  const key = d.decks.join(" + ");
  const rec = summary.get(key) ?? { key, count: 0, frames: 0 };
  rec.frames += d.end - d.start;
  rec.count++;
  summary.set(key, rec);
  for (const seg of d.sections) {
    const fields = seg.sources.flatMap((src, k) => {
      const point = src.from;
      return [
        d.decks[k],
        d.ids[k],
        songs.get(d.ids[k]).title,
        point.frame,
        point.bar,
        point.beat,
        point.beats_from_drop,
      ];
    });
    table.push([
      seg.start,
      seg.end,
      time(seg.start, true),
      time(seg.end, true),
      ((seg.end - seg.start) / rate).toFixed(6),
      seg.start <= pin && seg.end > pin,
      ...fields,
    ]);
  }
}
assert.equal(table.length - 1, q.doubles.length);
assert.equal(summary.size, 6);
fs.writeFileSync(
  path.join(folder, "overlaps.csv"),
  table
    .map((row) =>
      row.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(","),
    )
    .join("\r\n") + "\r\n",
);

const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 940" width="1440" height="940" role="img" aria-labelledby="title desc"><title id="title">Twenty minutes on four decks</title><desc id="desc">All ${q.entries.length} audible entries colored by exact edit. The gold line marks the favorite at ${time(pin, true)}. Six rows show how long every pair reached the master.</desc><g font-family="Segoe UI, Arial, sans-serif" style="font-variant-numeric:tabular-nums">`,
];
const add = (s) => svg.push(s);
const rect = (x, y, w, h, color, r = 0) =>
  add(
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${color}"/>`,
  );
const line = (x, y, x2, y2, color = dim, w = 1) =>
  add(
    `<path d="M${x} ${y} L${x2} ${y2}" stroke="${color}" stroke-width="${w}"/>`,
  );
const txt = (x, y, s, size = 19, c = ink, weight = 400, align = "start") =>
  add(
    `<text x="${x}" y="${y}" fill="${c}" font-size="${size}" font-weight="${weight}" text-anchor="${align}">${esc(s)}</text>`,
  );
rect(0, 0, 1440, 940, "#0c1016");
for (let i = 0; i < 4; i++)
  line(
    50 + i * 9,
    57,
    56 + i * 9,
    36 - (i % 2) * 6,
    i === 3 ? "#69bbff" : hues[0],
    5,
  );
txt(98, 55, "SELECTA     /     SHARED TAKE", 17, grey, 650);
txt(
  1390,
  55,
  "A friend’s local master     ·     " + time(finish, true),
  19,
  grey,
  500,
  "end",
);
txt(49, 116, "Twenty minutes on four decks", 44, ink, 700);
txt(
  1390,
  114,
  q.entries.length +
    " entries     /     " +
    q.doubles.length +
    " pairwise overlaps",
  22,
  ink,
  550,
  "end",
);
for (let i = 0; i < 4; i++) {
  const x = 52 + i * 319;
  rect(x, 158, 18, 18, hues[i], 4);
  txt(x + 31, 174, crate[i].title, 20, ink, 550);
}
const L = 150,
  R = 1390,
  W = R - L;
const x = (f) => L + (W * f) / finish;
for (let i = 0; i < 4; i++) {
  const y = 237 + 49 * i;
  txt(51, y + 25, "Deck " + (i + 1), 20, ink, 600);
  rect(L, y, W, 35, "#1e2733", 4);
}
for (let m = 0; m <= 20; m += 2) {
  const left = x(m * 60 * rate);
  line(left, 231, left, 427, dim);
  txt(left, 454, two(m) + ":00", 17, grey, 500, m === 20 ? "end" : "middle");
}
for (const e of q.entries) {
  const s = songs.get(e.id);
  const left = x(e.start),
    w = x(e.end) - left;
  add(
    `<g><title>${esc(s.title)} · deck ${e.deck} · ${time(e.start, true)} to ${time(e.end, true)}</title>`,
  );
  rect(left, 237 + (e.deck - 1) * 49, w, 35, s.hue, Math.min(3, w / 2));
  add("</g>");
}
const sx = x(pin);
line(sx, 215, sx, 426, gold, 3);
add(`<path d="M${sx - 7} 218h14l-7 9Z" fill="${gold}"/>`);
txt(sx, 207, "Favorite   " + time(pin, true), 18, gold, 650, "middle");
txt(
  50,
  495,
  "Color shows the edit heard on the master. Dark gaps include time spent in headphones only.",
  19,
  grey,
);
line(50, 523, 1390, 523);
txt(50, 570, "Time together", 28, ink, 650);
txt(606, 570, "Entries", 16, grey, 600, "end");
txt(739, 570, "Duration", 16, grey, 600, "end");
const totals = [...summary.values()].sort(
  (a, b) => b.frames - a.frames || a.key.localeCompare(b.key),
);
for (const [i, t] of totals.entries()) {
  const y = 596 + 41 * i;
  txt(52, y + 17, t.key, 20, ink, 600);
  rect(137, y + 3, 366, 12, "#22303f", 4);
  rect(137, y + 3, (366 * t.frames) / totals[0].frames, 12, "#66cdd6", 4);
  txt(605, y + 17, t.count, 19, ink, 500, "end");
  txt(739, y + 17, time(t.frames, true), 18, ink, 550, "end");
}
rect(798, 548, 592, 304, "#19212e", 14);
txt(829, 590, "Favorite at " + time(pin, true), 27, gold, 650);
txt(829, 627, "Deck 2’s last entry", 19, grey, 500);
for (const [i, edit] of saved.ids.entries()) {
  const t = songs.get(edit),
    p = saved.sections[0].sources[i].from;
  const y = 678 + 68 * i;
  rect(829, y - 22, 29, 29, t.hue, 6);
  txt(843.5, y, saved.decks[i], 20, "#10141b", 700, "middle");
  txt(873, y, t.title, 21, ink, 600);
  txt(1357, y, "Bar " + p.bar + "   ·   Beat " + p.beat, 19, ink, 600, "end");
  txt(874, y + 25, edit.slice(0, 12), 16, grey, 400);
  txt(1357, y + 25, "Source  " + time(p.frame, true), 16, grey, 400, "end");
}
line(829, 793, 1358, 793);
txt(829, 828, "Both on air until " + time(saved.end, true), 19, ink, 500);
txt(
  1358,
  828,
  ((saved.end - saved.start) / rate).toFixed(3) + " s",
  19,
  ink,
  600,
  "end",
);
line(50, 874, 1390, 874);
txt(
  50,
  912,
  "A four-deck passage contributes six pairs. Pair durations can add up to more than the length of the take.",
  18,
  grey,
);
txt(1390, 912, "48 kHz    /    4 beats per bar", 17, grey, 500, "end");
add("</g></svg>");
fs.writeFileSync(path.join(folder, "set-map.svg"), svg.join("\n"));
console.log(
  "Mapped",
  q.entries.length,
  "entries and",
  q.doubles.length,
  "pair intervals",
  totals,
);
