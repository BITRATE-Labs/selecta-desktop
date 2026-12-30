// Run from the repository root on Windows with Node and the desktop toolchain.
// The PNG ships as a static asset. No browser, audio or Rust on the web server.
import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { build } from "esbuild";
import { browser } from "../web/cdp.mjs";

function render(
  { drawWave, readWave, drawLogoBars, stillBars, WaveOverlay, waveNotes },
  input,
  css,
) {
  const data = Uint8Array.from(globalThis.atob(input), (c) => c.charCodeAt(0));
  const header = new DataView(data.buffer);
  const length = header.getUint32(0, true);
  const drop = header.getUint32(4, true);
  const side = header.getUint32(8, true);
  const { bins } = readWave(data.buffer.slice(12));
  const canvas = globalThis.document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 630;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#161718";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(600, 188);
  ctx.scale(373 / 33, 373 / 33);
  drawLogoBars(ctx, stillBars, 1);
  ctx.restore();

  // Render one eight-bar passage twice. The four slices at the handoff
  // follow the logo's angle but keep the shape of the real RGB trace.
  const height = 196;
  const center = canvas.width / 2;
  const tilt = Math.tan((16 * Math.PI) / 180) * (height / 2);
  const stripe = 32;
  const start = center - (stillBars.length * stripe) / 2;
  const top = 376;
  ctx.translate(0, top);
  function wave(mode) {
    const layer = globalThis.document.createElement("canvas");
    layer.width = canvas.width;
    layer.height = height;
    drawWave(
      layer.getContext("2d"),
      bins,
      drop - side,
      side * 2,
      length,
      canvas.width,
      height,
      "",
      mode,
      false,
    );
    return layer;
  }
  const rgb = wave("rgb");
  const bands = wave("3band");
  // Compare the same passage before the crop. Comparing opposite sides of
  // the drop would mistake a change in the music for a change in the paint.
  function contrast(layer) {
    const { data } = layer
      .getContext("2d")
      .getImageData(0, 0, layer.width, height);
    let sum = 0;
    for (let p = 0; p < data.length; p += 4) {
      const light = 0.213 * data[p] + 0.715 * data[p + 1] + 0.072 * data[p + 2];
      sum += Math.max(0, light - 23) * data[p + 3];
    }
    return sum;
  }
  const ratio = contrast(rgb) / contrast(bands);
  if (!(ratio > 0.8 && ratio < 1.2))
    throw Error(
      "Check RGB and three-band brightness before generating the card",
    );
  function slice(layer, x, end) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x + tilt, 0);
    ctx.lineTo(end + tilt, 0);
    ctx.lineTo(end - tilt, height);
    ctx.lineTo(x - tilt, height);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(layer, 0, 0);
    ctx.restore();
  }
  slice(rgb, -tilt, start);
  slice(bands, canvas.width - start, canvas.width + tilt);
  const ink = rgb.getContext("2d");
  ink.globalCompositeOperation = "source-in";
  for (const [index, { color }] of stillBars.entries()) {
    ink.fillStyle = color;
    ink.fillRect(0, 0, rgb.width, height);
    const x = start + index * stripe;
    slice(rgb, x + 1, x + stripe - 1);
  }

  function tick(x, size, color) {
    ctx.fillStyle = color;
    for (const y of [0, height]) {
      ctx.beginPath();
      ctx.moveTo(x - size, y);
      ctx.lineTo(x + size, y);
      ctx.lineTo(x, y ? y - size : y + size);
      ctx.fill();
    }
  }
  for (let beat = 1; beat < 32; beat++) {
    if (beat === 16) continue;
    const x = (beat * canvas.width) / 32;
    if (beat % 4) tick(x, 6, "#6b6b6c");
    else tick(x, 9, "#bfbfbe");
  }
  tick(center, 17, "#fff");

  // Use the same flag, hot cue and Smart Sync guide as the decks.
  const span = 2 * side,
    bar = span / 8;
  const song = {
    mine: {
      cues: [
        {
          key: "build",
          at: 2 * bar,
          slot: null,
          art: { icon: "mark", ink: "red" },
        },
        { key: "pad", at: 6 * bar, slot: 0 },
      ],
    },
  };
  const scale = 5 / 3,
    w = canvas.width / scale,
    h = height / scale;
  const lane = {
    w,
    h,
    span,
    scale,
    text: 1,
    length: span,
    cue: -span,
    markers: true,
    points: [],
    notes: waveNotes(song, w, h, span),
  };
  const overlay = new WaveOverlay();
  ctx.scale(scale, scale);
  overlay.setup(ctx, lane);
  overlay.draw(ctx, lane, 0);

  const doc = globalThis.document;
  const style = doc.createElement("style");
  style.textContent = css;
  doc.head.appendChild(style);
  doc.body.style.margin = "0";
  canvas.style.display = "block";
  const guide = doc.createElement("span");
  guide.className = "snapLanding";
  Object.assign(guide.style, {
    top: top + "px",
    height: height + "px",
    left: (canvas.width * 5) / 8 + "px",
    fontSize: "15px",
    transform: "translateX(-50%) scaleX(" + scale + ")",
  });
  doc.body.replaceChildren(canvas, guide);
  if (
    !guide.offsetWidth ||
    !lane.notes[0]?.width ||
    lane.notes.some(({ name, note }) => name || note) ||
    !lane.notes[1]?.hot
  )
    throw Error("Check the card's deck markers");
  return { width: canvas.width, height: canvas.height };
}

const wave = execFileSync("cargo", [
  "run",
  "--quiet",
  "--locked",
  "-p",
  "selecta-engine",
  "--example",
  "share-card",
]);
const bundle = await build({
  stdin: {
    contents: `
      export { drawWave } from "./src/wave-painter";
      export { readWave } from "./src/wave-envelope";
      export { drawLogoBars, stillBars } from "./src/logo-bars";
      export { WaveOverlay } from "./src/wave-overlay";
      export { waveNotes } from "./src/wave-markers";
    `,
    resolveDir: process.cwd(),
  },
  write: false,
  bundle: true,
  format: "iife",
  globalName: "selecta",
});
const parent = resolve(tmpdir());
const dir = mkdtempSync(join(parent, "selecta-share-card-"));
const edge = await browser(dir);
try {
  await edge.page.evaluate(bundle.outputFiles[0].text);
  const css = readFileSync("src/decks.css", "utf8");
  const size = await edge.page.evaluate(
    `(${render})(selecta, "${wave.toString("base64")}", ${JSON.stringify(css)})`,
  );
  await edge.page.call("Emulation.setDeviceMetricsOverride", {
    ...size,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const { data: png } = await edge.page.call("Page.captureScreenshot", {
    format: "png",
  });
  writeFileSync(
    process.argv[2] ?? "web/public/selecta-card.png",
    Buffer.from(png, "base64"),
  );
} finally {
  edge.close();
  if (dirname(dir) === parent)
    await rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 250,
    });
}
