import { colorOf, dark, face, ink, soft, type Ctx } from "./stage-canvas";
import { deckTitle, wave } from "./stage-decks";
import { headline } from "./stage-track-card";
import type { DeckView, Scene } from "./stage-draw";
import type { Layout, Zone } from "./stage-layout";

// Orbit allocates 512 x 300 to the laptop. Cache everything that doesn't move,
// including a fictitious library. This surface never samples the app window.
const chrome = "#1c222b",
  panel = "#121820",
  button = "#313a46",
  mint = "#70e4d8";
const channels = [1, 2, 0, 3];
let backdrop: OffscreenCanvas | undefined;

// Fixed copy keeps the miniature still between frames and never reads the library.
const words =
  "lorem ipsum dolor sit amet consectetur adipiscing elit donec tempus gravida varius libero lectus tortor finibus phasellus pretium ligula consequat felis mauris lacus orci nibh tempor posuere curae eros arcu sed netus integer neque facilisis augue fames tellus primis molestie nulla".split(
    " ",
  );
function sample(seed: number, count: number) {
  const result = [];
  for (let n = 0; n < count; n++) {
    const word = words[(seed * 17 + n * 7 + n * n) % words.length];
    result.push(word[0].toUpperCase() + word.slice(1));
  }
  return result.join(" ");
}

function library(g: OffscreenCanvasRenderingContext2D, side: number) {
  const tile = [
    "#855e49",
    "#467377",
    "#714356",
    "#254460",
    "#80587a",
    "#6e7458",
  ];
  g.save();
  g.translate(side * 256, 215);
  g.fillStyle = panel;
  g.fillRect(1, 0, 254, 80);
  g.fillStyle = chrome;
  g.fillRect(1, 0, 254, 10);
  g.fillStyle = dark;
  g.fillRect(12, 2, 107, 6);
  g.fillStyle = mint;
  g.fillRect(3, 2, 6, 6);
  g.fillRect(124, 2, 6, 6);
  g.fillRect(151, 2, 6, 6);
  g.fillStyle = button;
  g.fillRect(132, 2, 16, 6);
  g.fillRect(159, 2, 22, 6);
  g.fillRect(1, 10, 254, 6);
  g.fillRect(62, 16, 1, 64);
  g.font = face(4);
  g.fillStyle = soft;
  g.fillText("Playlists", 5, 15);
  g.fillText("Title", 78, 15);
  g.fillText("Artist", 161, 15);
  g.fillText("BPM     Key      Time", 206, 15);
  for (let row = 0; row < 9; row++) {
    const y = 17 + 7 * row;
    const n = row * 31 + side * 17;
    if (row === side + 2) {
      g.fillStyle = "#274342";
      g.fillRect(1, y, 60, 7);
    }
    if (row === side * 3 + 1) {
      g.fillStyle = "#254541";
      g.fillRect(63, y, 192, 7);
    }
    g.fillStyle = row === side + 2 ? mint : "#657589";
    g.fillRect(4, y + 2, 3, 3);
    g.fillStyle = tile[(n >> 1) % tile.length];
    g.fillRect(71, y + 1, 5, 5);
    g.fillStyle = "#8796aa";
    g.fillText(String(1 + row + side * 9), 64, y + 5);
    g.fillStyle = "#99a9bd";
    g.fillText(sample(n + 7, 1 + (n % 3)), 10, y + 5, 49);
    g.fillText(sample(n + 19, 1 + (n % 2)), 161, y + 5, 42);
    g.fillText(String([174, 175, 172, 173, 174, 174, 176][n % 7]), 206, y + 5);
    g.fillText(1 + (n % 12) + (n % 7 ? "A" : "B"), 222, y + 5);
    g.fillText(
      3 + (n % 3) + ":" + String((n * 13) % 60).padStart(2, "0"),
      237,
      y + 5,
    );
    g.fillStyle = "#dae0e8";
    const variant = ["", " (Original Mix)", "", " (VIP)", " Remix", ""][n % 6];
    g.fillText(sample(n, 2 + ((n >> 1) % 4)) + variant, 78, y + 5, 78);
  }
  g.restore();
}

function shell() {
  if (backdrop) return backdrop;
  backdrop = new OffscreenCanvas(1024, 600);
  const g = backdrop.getContext("2d")!;
  g.scale(2, 2);
  g.fillStyle = dark;
  g.fillRect(0, 0, 512, 300);
  g.fillStyle = chrome;
  g.fillRect(0, 0, 512, 13);
  g.fillRect(0, 296, 512, 4);
  g.font = face(8, 800);
  g.fillStyle = ink;
  g.fillText("Selecta", 5, 9);
  g.font = face(5);
  g.fillStyle = soft;
  g.fillText("File     View     Decks     Library     Session", 42, 9);
  g.fillStyle = dark;
  g.fillRect(157, 3, 90, 7);
  g.fillRect(331, 3, 36, 7);
  g.fillStyle = mint;
  g.fillRect(349, 3, 18, 7);
  g.fillRect(399, 3, 15, 7);
  g.fillRect(423, 297, 39, 2);
  g.fillStyle = soft;
  g.fillText("Search", 160, 8);
  g.fillText("Prac", 334, 8);
  g.fillStyle = dark;
  g.fillText("Perf", 352, 8);
  for (let a = 0; a < 8; a++) {
    g.fillStyle = a % 3 === 2 ? mint : "#8d9aab";
    g.fillRect(422 + 11 * a, 4, 5, 5);
  }
  g.fillStyle = chrome;
  g.fillRect(203, 111, 106, 102);
  for (let i = 0; i < 4; i++) {
    const x = 205 + channels[i] * 28;
    g.fillStyle = panel;
    g.fillRect(x, 113, 18, 97);
    for (let dial = 0; dial < 4; dial++) {
      g.fillStyle = button;
      g.beginPath();
      g.arc(x + 8, 131 + dial * 10, 3.8, 0, 2 * Math.PI);
      g.fill();
      g.fillStyle = soft;
      g.fillRect(x + 7.5, 127 + dial * 10, 1, 3);
    }
    g.fillStyle = dark;
    g.fillRect(x + 6, 173, 3, 32);
    g.fillRect(x + 14, 173, 2, 32);
  }
  for (let i = 0; i < 4; i++) {
    const x = i % 2 ? 310 : 1,
      y = i < 2 ? 111 : 163;
    g.fillStyle = chrome;
    g.fillRect(x, y, 201, 50);
    g.fillStyle = panel;
    g.fillRect(x, y + 13, 201, 9);
    g.fillStyle = soft;
    g.fillText("Jump      Hot Cue      Loop      Sampler", x + 32, y + 29);
    g.fillStyle = button;
    for (let k = 0; k < 8; k++)
      g.fillRect(x + 30 + 25 * (k % 4), y + 32 + 9 * Math.floor(k / 4), 23, 7);
    for (let k = 0; k < 3; k++) g.fillRect(x + 136, y + 24 + k * 9, 39, 7);
    g.fillStyle = dark;
    g.fillRect(x + 188, y + 24, 2, 23);
    g.fillStyle = soft;
    g.fillRect(x + 182, y + 34, 14, 3);
  }
  library(g, 0);
  library(g, 1);
  return backdrop;
}

function player(
  c: Ctx,
  i: number,
  d: DeckView | undefined,
  color: string,
  zone: Zone,
) {
  const x = i % 2 ? 310 : 1,
    y = i < 2 ? 111 : 163;
  const loaded = !!d?.id && d.length > 0;
  c.fillStyle = color;
  c.fillRect(x + 3, y + 2, 10, 9);
  c.fillRect(x + 30, y + 30, 19, 1);
  c.fillRect(207 + channels[i] * 28, 115, 14, 7);
  c.fillStyle = dark;
  c.font = face(8, 800);
  c.fillText(String(i + 1), x + 5.5, y + 9);
  c.fillStyle = loaded && d.playing ? "#55eba9" : button;
  c.fillRect(x + 3, y + 26, 23, 21);
  if (loaded && d.playing) {
    c.fillStyle = dark;
    c.fillRect(x + 10, y + 32, 3, 9);
    c.fillRect(x + 16, y + 32, 3, 9);
  } else {
    c.fillStyle = loaded ? mint : soft;
    c.beginPath();
    c.moveTo(x + 11, y + 32);
    c.lineTo(x + 19, y + 36.5);
    c.lineTo(x + 11, y + 41);
    c.fill();
  }
  const channel = 205 + channels[i] * 28;
  const level = loaded && d.playing ? Math.max(0, Math.min(1, d.level)) : 0;
  c.fillStyle = mint;
  c.fillRect(channel + 14, 205, 2, -32 * level);
  c.fillStyle = soft;
  c.fillRect(channel + 2, 202 - Math.round(29 * (d?.fader ?? 0)), 11, 3);
  if (!loaded) return;
  const position = Math.max(0, Math.min(1, d.pos / d.length));
  c.fillStyle = color;
  c.fillRect(x + 2, y + 17, 197 * position, 2);
  c.fillStyle = ink;
  c.fillRect(x + 2 + 197 * position, y + 14, 1, 7);
  const name = deckTitle(d, zone);
  const { rows, size } = headline(c, name.text, 110, 1, 7, 9);
  c.font = face(size, 750);
  c.fillStyle = name.color;
  c.fillText(rows[0] ?? "", x + 17, y + 9);
  c.font = face(7, 700);
  c.fillStyle = ink;
  const t = Math.max(0, Math.floor(d.pos / 48000));
  c.fillText(
    Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0"),
    x + 131,
    y + 9,
  );
  if (d.bpm > 0) c.fillText(Math.round(d.bpm) + " BPM", x + 162, y + 9);
  c.fillStyle = color;
  c.fillRect(x + 136, y + 33, 39, 7);
  if (d.loop_out > d.loop_in) c.fillRect(x + 136, y + 42, 39, 7);
}

export function laptopDesk(
  c: Ctx,
  z: Zone,
  s: Scene,
  w: number,
  h: number,
  layout: Layout,
) {
  c.save();
  c.scale(w / 512, h / 300);
  c.drawImage(shell(), 0, 0, 512, 300);
  c.textAlign = "left";
  c.textBaseline = "alphabetic";
  const query = { ...z };
  for (let i = 0; i < 4; i++) {
    query.deck = i;
    const d = i < s.count ? s.deck(query) : undefined;
    const color = colorOf(layout, i),
      y = 14 + i * 24;
    c.fillStyle = "#10161d";
    c.fillRect(0, y, 512, 23);
    if (d?.id && d.length && d.bins?.length)
      wave(c, z.id + "-deck" + i, d, s, 0, y, 512, 23, 32, color, 0, 2);
    else {
      c.fillStyle = button;
      c.fillRect(0, y + 11, 512, 1);
    }
    c.fillStyle = color;
    c.fillRect(3, y + 5, 13, 13);
    c.fillStyle = dark;
    c.font = face(10, 800);
    c.fillText(String(i + 1), 6, y + 15);
    player(c, i, d, color, z);
  }
  c.restore();
}
