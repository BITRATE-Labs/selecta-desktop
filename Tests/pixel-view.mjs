// Icons in line with their words, and text in the middle of its row, measured
// on the drawn pixels of the real desk in headless Edge. Run `npx vite build`
// first. It checks the title bar, the deck headers and the song rows at a few
// sizes and names what is off. --site checks another build.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { inflateSync } from "node:zlib";
import { openWindow, viewFixture } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

// The PNG Paeth filter predicts a byte from left, above and upper left.
function paeth(a, b, c) {
  const p = Math.abs(b - c);
  const q = Math.abs(a - c);
  const r = Math.abs(a + b - 2 * c);
  return p <= q && p <= r ? a : q <= r ? b : c;
}

function decodeRow(raw, data, y, line, bytes) {
  const filter = raw[y * (line + 1)];
  const from = y * (line + 1) + 1;
  const to = y * line;
  for (let x = 0; x < line; x++) {
    const a = x >= bytes ? data[to + x - bytes] : 0;
    const b = y ? data[to + x - line] : 0;
    let add = 0;
    if (filter === 1) add = a;
    else if (filter === 2) add = b;
    else if (filter === 3) add = (a + b) >> 1;
    else if (filter === 4) {
      const c = y && x >= bytes ? data[to + x - line - bytes] : 0;
      add = paeth(a, b, c);
    }
    data[to + x] = raw[from + x] + add;
  }
}

/** The pixels of an 8-bit PNG, as Edge writes them. */
function decode(png) {
  const parts = [];
  let width, height, bytes;
  for (let at = 8; at < png.length;) {
    const size = png.readUInt32BE(at);
    const kind = png.toString("latin1", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + size);
    if (kind === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bytes = body[9] === 6 ? 4 : 3;
    }
    if (kind === "IDAT") parts.push(body);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const line = width * bytes;
  const data = Buffer.alloc(line * height);
  for (let y = 0; y < height; y++) decodeRow(raw, data, y, line, bytes);
  return { width, height, bytes, data };
}

/** Top and bottom of what is drawn in a box, to a fraction of a pixel: a row
 * that is only partly covered is fainter than the strongest one. */
function ink(drawn, bare, [left, top, right, bottom]) {
  const { width, height, bytes, data } = drawn;
  const rows = [];
  for (let y = Math.max(0, top); y < Math.min(height, bottom); y++) {
    let most = 0;
    for (let x = Math.max(0, left); x < Math.min(width, right); x++) {
      const at = (y * width + x) * bytes;
      let sum = 0;
      for (let c = 0; c < 3; c++)
        sum += Math.abs(data[at + c] - bare.data[at + c]);
      if (sum > most) most = sum;
    }
    rows.push(most);
  }
  const full = Math.max(...rows);
  if (full < 40) return;
  const lit = (v) => v > full * 0.12;
  const first = rows.findIndex(lit);
  const last = rows.findLastIndex(lit);
  const y = Math.max(0, top);
  return [y + first + 1 - rows[first] / full, y + last + rows[last] / full];
}

/** In the page: every icon with a word beside it, and every text in a
 * coloured or bordered row. */
const look = `(() => {
  const z = devicePixelRatio;
  const px = (v) => Math.round(v * z);
  const shown = (el) => {
    const s = getComputedStyle(el);
    if (s.visibility === "hidden" || +s.opacity === 0) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4 || el.closest(".sr,dialog:not([open]),[popover]:not(:popover-open),.compact:not(.expanded)>.menuBar")) return false;
    for (const [fx, fy] of [[0.5, 0.5], [0.2, 0.5]]) {
      const hit = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
      if (hit && (el.contains(hit) || hit.contains(el))) return true;
    }
    return false;
  };
  const name = (el) => (el.closest("header") ? "header " : "") + label(el);
  const label = (el) => {
    const id = el.closest("[data-id]");
    const own = el.closest("[class]:not(svg)");
    return (id && id.contains(own) || !own ? id?.dataset.id + (own ? " " : "") : "") +
      (own ? "." + [...own.classList].join(".") : "");
  };
  // Capitals and figures have flat tops and stand on the line.
  const capitals = [];
  const add = (el, text, letters, line) => {
    if (letters.length)
      capitals.push({ el, text, line, letters: letters.slice(0, 6) });
  };
  const walk = document.createTreeWalker(document.querySelector("main"), NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node; (node = walk.nextNode()); ) {
    const el = node.parentElement;
    if (!node.data.trim() || el.closest("svg,option,select,textarea,script,style") || !shown(el)) continue;
    const lines = new Map();
    for (const m of node.data.matchAll(/[A-Z0-9]/g)) {
      range.setStart(node, m.index);
      range.setEnd(node, m.index + 1);
      const r = range.getBoundingClientRect();
      if (r.width < 2) continue;
      // Text cut off by its box is not drawn.
      const cut = el.getBoundingClientRect();
      if (r.right > cut.right + 1 && getComputedStyle(el).overflowX !== "visible") continue;
      const key = Math.round(r.top);
      lines.has(key) || lines.set(key, []);
      lines.get(key).push(r);
    }
    for (const letters of lines.values()) add(el, node.data.trim().slice(0, 24), letters, letters[0]);
  }
  for (const el of document.querySelectorAll("main select")) {
    if (!shown(el)) continue;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    if (s.color === "rgba(0, 0, 0, 0)" || s.opacity < 0.1) continue;
    const text = el.selectedOptions[0]?.text ?? "";
    if (!/^[A-Z0-9]/.test(text) || s.textAlign === "center") continue;
    const size = parseFloat(s.fontSize), left = r.left + parseFloat(s.paddingLeft) + 1;
    const letter = { left, right: left + size * 0.75, top: r.top + 2, bottom: r.bottom - 2 };
    add(el, text, [letter], letter);
  }
  const boxes = (c) => c.letters.map((r) => [px(r.left), px(r.top) - 1, px(r.right), px(r.bottom) + 1]);
  const icons = [];
  for (const svg of document.querySelectorAll("main svg")) {
    const r = svg.getBoundingClientRect();
    if (r.height < 7 || r.height > 60 || !shown(svg)) continue;
    let beside, near = 14;
    const holder = svg.closest("button,label,p,.presetPicker,.liveDeck") ?? svg.parentElement;
    for (const c of capitals) {
      if (!holder.contains(c.el)) continue;
      const l = c.letters[0], end = c.letters.at(-1);
      if (l.bottom < r.top + r.height * 0.4 || l.top > r.bottom - r.height * 0.4) continue;
      const gap = Math.min(Math.abs(l.left - r.right), Math.abs(r.left - end.right));
      if (gap < near) (near = gap), (beside = c);
    }
    if (beside)
      icons.push({ what: name(holder), text: beside.text, icon: [px(r.left) - 1, px(r.top) - 1, px(r.right) + 1, px(r.bottom) + 1],
        word: boxes(beside) });
  }
  // The nearest box around a text that can be seen, and its inner edges.
  const rows = new Map();
  for (const c of capitals) {
    let row = c.el, block = c.el;
    for (; row && row.tagName !== "MAIN"; block = row, row = row.parentElement) {
      const s = getComputedStyle(row);
      if (s.display === "inline") continue;
      const seen = (v) => !/^(transparent|rgba\\(.*, 0?(\\.0\\d*)?\\))$/.test(v);
      const shade = s.boxShadow.match(/^(.*\\)) 0px ([\\d.]+)px 0px 0px inset/);
      const line = shade && seen(shade[1]) ? +shade[2] : 0;
      const top = parseFloat(s.borderTopWidth), bottom = parseFloat(s.borderBottomWidth);
      if (!(seen(s.backgroundColor) || s.backgroundImage !== "none" || (top && seen(s.borderTopColor)) || (bottom && seen(s.borderBottomColor)))) continue;
      const r = row.getBoundingClientRect();
      if (r.height > 70 * Math.max(1, parseFloat(getComputedStyle(document.documentElement).fontSize) / 10)) break;
      let cell = rows.get(row);
      cell || rows.set(row, (cell = { what: name(row), edge: [px(r.top) + Math.round((top + line) * z), px(r.bottom) - Math.round(bottom * z)], blocks: new Map() }));
      if (!cell.blocks.has(block)) cell.blocks.set(block, []);
      cell.blocks.get(block).push(c);
      break;
    }
  }
  const texts = [];
  for (const { what, edge, blocks } of rows.values())
    for (const list of blocks.values())
      texts.push({ what, edge, text: list.map((c) => c.text).join(" / ").slice(0, 60), letters: list.map(boxes) });
  // On half pixels an edge and its icon are blurred.
  const loose = [...document.querySelectorAll("header button")].filter((el) => {
    const r = el.getBoundingClientRect();
    return shown(el) && (r.top % 1 || r.height % 2);
  }).map((el) => name(el));
  return { icons, texts, loose };
})()`;

const plain =
  "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
const hidden =
  "main *{-webkit-text-fill-color:transparent!important;text-shadow:none!important}main svg{visibility:hidden!important}";

async function desk(site) {
  const { server, call, e, close, size } = await openWindow(
    viewFixture("pixels"),
    site,
  );
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: mock });
  const picture = async () =>
    decode(
      Buffer.from(
        (
          await call("Page.captureScreenshot", {
            format: "png",
            optimizeForSpeed: true,
          })
        ).data,
        "base64",
      ),
    );
  return {
    close,
    async open(text) {
      await call("Page.navigate", {
        url: `http://127.0.0.1:${server.address().port}/index.html?visuals&flx&library=40&text=${text}`,
      });
      for (let n = 0; ; n++) {
        if (
          await e(
            `!!document.querySelector(".mixer")&&!!document.querySelector("[data-id=visuals]")`,
          )
        )
          break;
        if (n > 200) throw Error("The desk did not open");
        await delay(50);
      }
      await e(
        `void(document.head.append(Object.assign(document.createElement("style"),{textContent:${JSON.stringify(plain)}}),Object.assign(document.createElement("style"),{id:"bare",textContent:${JSON.stringify(hidden)},media:"not all"})))`,
      );
      // The jog wheels hold decks 1 and 2, which lights their headers.
      await e(
        `void(snap.obs={connected:true,missed:0},snap.pads.layer=[true,true,false,false,false,false,false,false],snap.token++)`,
      );
      await delay(1000);
      // The controller prompt covers part of a library row. Decline it before
      // measuring the full height of the letters in both panes.
      await e(`document.querySelector("[data-id=asio-offer-no]")?.click()`);
    },
    size,
    deck: (height) =>
      e(
        `void document.querySelector("main").style.setProperty("--desk-h","calc(${height}px * var(--text-scale))")`,
      ),
    async measure() {
      await delay(200);
      const seen = await e(look);
      const drawn = await picture();
      await e(`void(document.getElementById("bare").media="all")`);
      const bare = await picture();
      const around = (boxes) => {
        const found = boxes
          .map((box) => ink(drawn, bare, box))
          .filter(Boolean)
          .sort((a, b) => a[1] - a[0] - (b[1] - b[0]));
        // Q and J hang below the line: the middle one of the letters is safe.
        return found[found.length >> 1];
      };
      const icons = [];
      for (const { what, text, icon, word } of seen.icons) {
        const i = ink(drawn, bare, icon);
        const w = around(word);
        if (i && w)
          icons.push({
            what,
            text,
            off: (i[0] + i[1] - w[0] - w[1]) / 2,
            icon: i,
            word: w,
          });
      }
      const texts = [];
      for (const { what, text, edge, letters } of seen.texts) {
        const lines = letters.map(around).filter(Boolean);
        if (!lines.length) continue;
        const above = Math.min(...lines.map((l) => l[0])) - edge[0];
        const below = edge[1] - Math.max(...lines.map((l) => l[1]));
        texts.push({ what, text, off: (above - below) / 2, above, below });
      }
      return { icons, texts, loose: seen.loose };
    },
  };
}

/** Letters stand on whole pixels, so half a pixel is the best there is. The
 * rest is what the measuring itself can be off. */
const limit = 0.65;
const off = (seen) =>
  [
    ...seen.icons.map((i) => ({ ...i, kind: "icon beside" })),
    ...seen.texts.map((t) => ({ ...t, kind: "room around" })),
  ].filter((spot) => Math.abs(spot.off) > limit);
const say = ({ kind, what, text, off, icon, word, above, below }) =>
  `${kind} "${text}" in ${what}: ${off.toFixed(2)} px too ${off > 0 ? "low" : "high"}, ` +
  (icon
    ? `icon ${icon.map((v) => v.toFixed(1)).join(" to ")}, capitals ${word.map((v) => v.toFixed(1)).join(" to ")}`
    : `${above.toFixed(1)} above and ${below.toFixed(1)} below`);

// The sizes where the title bar and the deck headers were off, and the usual
// one. All text of these places must be in line.
const spots = [
  {
    width: 1920,
    height: 1032,
    text: 100,
    where: /^header|deckHead|deckNo|song/,
  },
  { width: 1920, height: 1032, text: 100, deck: 430, where: /deckHead|deckNo/ },
  { width: 1920, height: 1032, text: 115, where: /^header/ },
  { width: 3840, height: 2112, text: 115, where: /^header/ },
];

const at = process.argv.indexOf("--site");
const page = await desk(at < 0 ? "dist" : process.argv[at + 1]);
const wrong = [];
let measured = 0;
try {
  for (const { width, height, text, deck, where } of spots) {
    await page.size(width, height);
    await page.open(text);
    if (deck) await page.deck(deck);
    const size = `${width} wide, text ${text}%${deck ? `, decks ${deck}` : ""}`;
    const seen = await page.measure();
    const here = (list) => list.filter((spot) => where.test(spot.what));
    const near = { icons: here(seen.icons), texts: here(seen.texts) };
    measured += near.icons.length + near.texts.length;
    assert.ok(near.icons.length + near.texts.length > 5, "nothing at " + size);
    // The words of the title bar stand on one line.
    const lines = near.icons
      .filter((i) => i.what.startsWith("header"))
      .map((i) => `${i.text} on ${Math.round(i.word[1])}`);
    if (new Set(lines.map((l) => l.split(" ").at(-1))).size > 1)
      wrong.push(`${size}: title bar words apart: ${lines.join(", ")}`);
    wrong.push(
      ...seen.loose.map((what) => `${size}: ${what} is on half pixels`),
      ...off(near).map((spot) => `${size}: ${say(spot)}`),
    );
  }
} finally {
  page.close();
}
assert.deepEqual(wrong, []);
console.log(`${measured} icons and texts measured`);
