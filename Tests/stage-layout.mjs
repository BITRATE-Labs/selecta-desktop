// Stage layouts: the shipped defaults parse, and every mistake is reported
// in words instead of drawing a blank frame.
import assert from "node:assert/strict";
import console from "node:console";
import { URL } from "node:url";
import { readFileSync } from "node:fs";
import { parseLayout } from "../src/stage-layout.ts";

const read = (name) =>
  JSON.parse(
    readFileSync(new URL(`../src/stage-${name}.json`, import.meta.url)),
  );
const simple = parseLayout(read("simple"));
assert.deepEqual(
  simple.zones.map((z) => [z.content, z.style, z.w, z.h]),
  [["show", "simple", 1280, 720]],
);
const orbit = parseLayout(read("orbit"));
assert.deepEqual([orbit.w, orbit.h], [1920, 1080]);
const at = (id) => orbit.zones.find((z) => z.id === id);
// The front tile is 294x904; its picture is authored upright at 904x294.
const front = at("tv-front");
assert.deepEqual(
  [front.w, front.h, front.lw, front.lh, front.rotate],
  [294, 904, 904, 294, 90],
);
assert.deepEqual(
  [1, 2, 3, 4].map((n) => at("tv-" + n).style),
  ["pillar", "pillar", "pillar", "pillar"],
);
assert.deepEqual(
  [1, 2, 3, 4].map((n) => at("deck-" + n).deck),
  [2, 0, 1, 3], // Physical players C, A, B, D from the booth.
);
assert.deepEqual(
  ["ring-a", "ring-b"].map((id) => [at(id).part, at(id).parts]),
  [
    [0, 2],
    [1, 2],
  ],
);
assert.equal(front.style, "front");
assert.equal(at("laptop").content, "mirror");
assert.equal(at("laptop").split, "dj");
// Spec rects are [x0, y0, x1, y1): no tile reaches the reserved DMX strip
// at x 1712 and no two tiles overlap.
const tiles = orbit.zones.filter((z) => z.id !== "dmx");
for (const a of tiles) {
  assert.ok(a.x + a.w <= 1712, a.id);
  for (const b of tiles)
    if (a !== b)
      assert.ok(
        a.x + a.w <= b.x ||
          b.x + b.w <= a.x ||
          a.y + a.h <= b.y ||
          b.y + b.h <= a.y,
        a.id + " overlaps " + b.id,
      );
}

// Unity UVs start at the bottom left.
const uv = parseLayout({
  zones: [{ id: "u", uv: [0.5, 0, 1, 0.25], content: "blank" }],
});
assert.deepEqual(
  [uv.zones[0].x, uv.zones[0].y, uv.zones[0].w, uv.zones[0].h],
  [640, 540, 640, 180],
);

const fails = (layout, ...words) => {
  assert.throws(
    () => parseLayout(layout),
    (e) => words.every((w) => e.message.includes(w)),
  );
};
const zone = (z) => ({
  zones: [{ id: "z", rect: [0, 0, 100, 100], content: "blank", ...z }],
});
fails(zone({ rect: [1200, 0, 100, 100] }), "outside");
fails(zone({ rect: [0, 0, Infinity, 100] }), "rect");
fails(zone({ rect: [0, 0, 0, 100] }), "no area");
fails(zone({ rect: undefined }), "rect or a uv");
fails(zone({ uv: [0, 0, 1, 1] }), "not both");
fails(zone({ content: "lasers" }), "content");
fails(zone({ deck: 0 }), "deck");
fails(zone({ flip: "x" }), "flip");
fails(zone({ rotate: "90" }), "rotate");
fails(zone({ content: "image", src: "../x.png" }), "src");
fails(zone({ content: "clip", src: "../x.webm" }), "src");
const clean = parseLayout(zone({ content: "clip", src: "loop.webm" })).zones[0];
assert.deepEqual(
  [clean.effects, clean.intensity, clean.flashes],
  ["off", 0.65, false],
);
fails(zone({ effects: "strobe" }), "effects");
for (const intensity of [-0.1, 1.1, NaN, "1"])
  fails(zone({ intensity }), "intensity");
fails(zone({ flashes: "false" }), "flashes");
fails(zone({ content: "ring", part: 2, parts: 2 }), "part");
fails(zone({ scroll: "up" }), "scroll");
fails(
  {
    zones: [
      { id: "a", rect: [0, 0, 10, 10], content: "blank" },
      { id: "a", rect: [20, 0, 10, 10], content: "spectrum" },
    ],
  },
  "used twice",
);
fails({ zones: [] }, "zones");
fails([], "JSON object");
// Several problems are reported together.
fails(
  {
    background: "red",
    zones: [{ id: "a b", rect: [0, 0, 1, 1], content: "x" }],
  },
  "background",
  "id must",
  "content",
);
console.log("Stage layouts parse and report every mistake.");

const cards = read("orbit");
const panel = cards.zones.find((z) => z.id === "deck-1");
const configured = {
  ...panel,
  display: "track",
  artSize: 0,
  titleScale: 1.25,
  titleLines: 3,
};
const tweaked = parseLayout({ ...cards, zones: [configured] }).zones[0];
assert.deepEqual(
  [tweaked.artSize, tweaked.titleScale, tweaked.titleLines],
  [0, 1.25, 3],
);
for (const [key, value] of [
  ["artSize", -1],
  ["artSize", 0.41],
  ["titleScale", 0.64],
  ["titleScale", 2],
  ["titleLines", 0],
  ["titleLines", 2.5],
  ["titleLines", 4],
])
  fails({ ...cards, zones: [{ ...configured, [key]: value }] }, key);

for (const z of cards.zones)
  if (z.content === "deck" || z.content === "mirror") z.display = "track";
assert.equal(
  parseLayout(cards).zones.filter((z) => z.display === "track").length,
  5,
);
assert.equal(
  orbit.zones.some((z) => z.display === "track"),
  false,
);
fails({ ...cards, zones: [{ ...cards.zones[0], display: "bad" }] }, "display");

const logo = {
  id: "logo",
  rect: [8, 8, 160, 80],
  content: "image",
  src: "logo.png",
  mask: "cutout.png",
  blend: "screen",
  opacity: 0.75,
  stack: ["bloom", "zoom", "radial"],
};
// The name plate of older layouts is left out, and the rest still opens.
assert.equal(
  parseLayout({
    ...read("simple"),
    zones: [
      ...read("simple").zones,
      { ...logo, id: "plate", content: "badge" },
    ],
  }).zones.length,
  read("simple").zones.length,
);
const layers = { ...read("simple"), zones: [...read("simple").zones, logo] };
const overlay = parseLayout(layers).zones[1];
assert.deepEqual(overlay.stack, logo.stack);
assert.equal(overlay.mask, logo.mask);
assert.equal(
  parseLayout(
    zone({ content: "clip", src: "fill.webm", mask: "mask-rings.webm" }),
  ).zones[0].mask,
  "mask-rings.webm",
);
fails(zone({ content: "clip", src: "fill.webm", mask: "../bad.webm" }), "mask");
assert.equal(overlay.opacity, 0.75);
const hidden = { ...logo, bypassed: true };
const bypass = parseLayout({ ...layers, zones: [hidden] }).zones[0];
assert.equal(bypass.opacity, 0);
assert.equal(bypass.bypassed, true);
assert.equal(hidden.opacity, 0.75);
fails(zone({ bypassed: "true" }), "bypassed");
fails(zone({ id: "dmx", bypassed: true }), "DMX");
const mix = { transitions: [1, 8], glitches: [2], beats: 2, takeBeats: 0.5 };
assert.deepEqual(parseLayout({ ...zone({}), sceneMix: mix }).sceneMix, mix);
for (const sceneMix of [
  false,
  { transitions: [5] },
  { glitches: [3, 3] },
  { beats: 0 },
  { takeBeats: 15 },
  { glitches: "off" },
])
  fails({ ...zone({}), sceneMix }, "timing");
assert.equal(overlay.opacityBand, "off");
assert.equal(overlay.opacityDepth, 0.75);
assert.equal(overlay.maskFeather, 0);
assert.equal(overlay.maskBias, 0);
const linked = parseLayout(
  zone({
    content: "clip",
    src: "fill.webm",
    mask: "mask-rings.webm",
    maskFeather: 0.4,
    maskBias: -0.25,
    opacityBand: "mid",
    opacityDepth: 0.6,
    stack: ["spiral", "bloom"],
  }),
).zones[0];
assert.equal(linked.opacityBand, "mid");
assert.equal(linked.opacityDepth, 0.6);
assert.equal(linked.maskFeather, 0.4);
assert.equal(linked.maskBias, -0.25);
assert.deepEqual(linked.stack, ["spiral", "bloom"]);
for (const [field, value] of [
  ["opacityBand", "loudest"],
  ["opacityDepth", -0.01],
  ["opacityDepth", 1.01],
  ["mask", "../out.png"],
  ["maskFeather", -0.1],
  ["maskFeather", 1.1],
  ["maskBias", -1.1],
  ["maskBias", "0.2"],
  ["opacity", 1.1],
  ["stack", ["fake"]],
  ["blend", "unknown"],
])
  fails({ ...layers, zones: [{ ...logo, [field]: value }] }, field);

// A webcam is a layer like the others, and a layout never says which camera.
const webcam = (z) => zone({ content: "webcam", ...z });
const plain = parseLayout(webcam({ camera: "abc", deviceId: "abc" })).zones[0];
assert.deepEqual(
  [plain.shape, plain.zoom, plain.panX, plain.panY, plain.mirror],
  ["full", 1, 0, 0, false],
);
assert.deepEqual(
  [plain.border, plain.borderColor, plain.glow, plain.key, plain.keyStrength],
  [0, "selecta", 0, "", 0.4],
);
assert.ok(!JSON.stringify(plain).includes("abc"));
const worn = parseLayout(
  webcam({
    shape: "logo",
    src: "crew.png",
    zoom: 2.5,
    panX: -1,
    panY: 0.5,
    mirror: true,
    border: 0.03,
    borderColor: "#ff8800",
    glow: 0.7,
    key: "#00ff00",
    keyStrength: 0.6,
    opacityBand: "bass",
    mask: "rings.webm",
    stack: ["bloom"],
  }),
).zones[0];
assert.deepEqual(
  [worn.shape, worn.src, worn.zoom, worn.panX, worn.panY, worn.mirror],
  ["logo", "crew.png", 2.5, -1, 0.5, true],
);
assert.deepEqual([worn.border, worn.glow, worn.key], [0.03, 0.7, "#00ff00"]);
assert.deepEqual([worn.mask, worn.opacityBand], ["rings.webm", "bass"]);
for (const [field, value] of [
  ["shape", "star"],
  ["zoom", 0.9],
  ["zoom", 4.1],
  ["zoom", "2"],
  ["panX", -1.1],
  ["panY", NaN],
  ["mirror", "yes"],
  ["border", 0.11],
  ["borderColor", "red"],
  ["glow", 1.1],
  ["key", "green"],
  ["keyStrength", -0.1],
])
  fails(webcam({ [field]: value }), field);
fails(webcam({ shape: "logo" }), "logo");
fails(webcam({ shape: "logo", src: "../crew.png" }), "logo");
fails(webcam({ shape: "logo", src: "crew.jpg" }), "logo");
