import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { controls } from "../web/cdp.mjs";

// Two silent generated clips. The second supplies the moving mask.
const clips = new Map([
  [
    "stripes.webm",
    "gradients=s=384x216:r=12:d=2:n=5:c0=0x2dfae2:c1=0x126fee:c2=0xd948ff:c3=0xff894b:c4=0x2dfae2:x0=192:y0=108:x1=350:y1=130:t=spiral:speed=0.08,format=yuv420p",
  ],
  [
    "aperture.webm",
    "nullsrc=s=384x216:r=12:d=2,geq=lum='255*gt(cos(hypot(X-192,Y-108)*0.21-3*T+3*sin(6*atan2(Y-108,X-192))),0.05)':cb=128:cr=128",
  ],
]);
const bytes = new Map();
export function mixerMedia(path, response) {
  const name = path.slice("media/".length);
  if (!path.startsWith("media/") || !clips.has(name)) return false;
  if (!bytes.has(name)) {
    bytes.set(
      name,
      execFileSync(
        "ffmpeg",
        [
          "-loglevel",
          "error",
          "-f",
          "lavfi",
          "-i",
          clips.get(name),
          "-an",
          "-c:v",
          "libvpx",
          "-f",
          "webm",
          "pipe:1",
        ],
        { windowsHide: true },
      ),
    );
  }
  response.writeHead(200, {
    "Content-Type": "video/webm",
    "Content-Length": bytes.get(name).length,
  });
  response.end(bytes.get(name));
  return true;
}

export async function checkLayerMixer({ suite, desk, open, asked }) {
  const { e, edge, same, expect, shot, resize } = suite;
  const { click, key } = controls(edge.page);
  const full = { rect: [0, 0, 1280, 720], inset: 0 };
  const base = { id: "base", content: "shader", scene: "tunnel", ...full };
  const cover = {
    id: "overlay",
    content: "clip",
    src: "stripes.webm",
    mask: "aperture.webm",
    opacity: 0.75,
    opacityBand: "bass",
    opacityDepth: 0.4,
    overlay: true,
    ...full,
  };
  const plate = {
    id: "plate",
    content: "badge",
    overlay: true,
    rect: [1130, 664, 120, 32],
  };
  const layout = {
    name: "Two layers",
    size: [1280, 720],
    zones: [base, cover, plate],
  };
  desk.media = [...clips.keys()];
  desk.shows.simple = { layout, revision: 42, fadeMs: 0 };
  const orbit = JSON.parse(
    readFileSync(new URL("../src/stage-orbit.json", import.meta.url), "utf8"),
  );
  const saved = { name: "scene", size: [1280, 720], zones: [base] };
  desk.savedLayouts = {
    revision: 2,
    items: [
      { id: "layout-1", venue: "simple", name: "Quiet set", layout: saved },
      { id: "layout-2", venue: "orbit", name: "Wide set", layout: orbit },
    ],
  };
  const takes = () =>
    asked.filter((request) => request.action === "take").length;
  const before = takes();
  await open(1440, 900);
  const names =
    '[...document.querySelectorAll(".vjMix li b")].map(b=>b.textContent)';
  const field = (selector) =>
    `document.querySelector('.vjMixFields ${selector}')`;
  const choose = (index, value) =>
    e(
      `{const s=document.querySelectorAll(".vjMixFields select")[${index}];s.value="${value}";s.dispatchEvent(new Event("change",{bubbles:true}))}`,
    );
  await expect('!!document.querySelector(".vjMix")');
  same(await e(names), ["overlay", "base"]);
  await expect(
    'document.querySelector(".vjMix li").textContent.includes("stripes.webm") && document.querySelector(".vjMix li small").textContent.includes("aperture.webm")',
  );
  await expect(
    'document.querySelector(".vjMix li:last-child").textContent.includes("Breakneck")',
  );
  await expect(
    'document.querySelector(\'[data-agent="visuals.show-tunnel"] small\')?.textContent==="Source"',
  );
  await expect(`${field("input")}.value==="0.75"`);
  await click(".vjMix li:last-child button");
  await expect(`${field("input")}.value==="1"`);
  await click(".vjMix li:first-child button");
  await choose(0, "screen");
  await expect(`${field("select")}.value==="screen"`);
  await click('.vjMix [aria-label="Hide layer overlay"]');
  await expect(
    "!!document.querySelector('.vjMix [aria-label=\"Show layer overlay\"]')",
  );
  await click('.vjMix [aria-label="Show layer overlay"]');
  await expect(`${field("input")}.value==="0.75"`);
  await choose(1, "None");
  await expect('!document.querySelector(".vjMix li small")');
  await e(
    '[...document.querySelectorAll(".vjDesk>.vjBar button")].find(b=>b.textContent==="Undo").click()',
  );
  await expect(
    'document.querySelector(".vjMix li small")?.textContent.includes("aperture.webm")',
  );
  await e(
    `{const input=${field("input")};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(input,0.54);input.dispatchEvent(new Event("input",{bubbles:true}))}`,
  );
  await expect(`${field("input")}.value==="0.54"`);
  const ready = 'document.querySelector(".vjSwitch .vjTake")?.disabled===false';
  await expect(ready);
  for (const [w, h] of [
    [1366, 768],
    [1000, 700],
    [1800, 1200],
  ]) {
    await resize(w, h);
    await expect(
      `innerWidth===${w} && [".vjDesk",".vjMix",".vjMixFields",".vjRight"].every(q=>{const el=document.querySelector(q);return el.scrollWidth<=el.clientWidth+1})`,
    );
    await expect(
      'document.querySelector(".vjVisuals .vjTile:last-child").getBoundingClientRect().bottom<=document.querySelector(".vjVisuals + .vjRow").getBoundingClientRect().top',
    );
    await shot("layer-mixer-" + w);
  }
  await click(".vjMixHeader button:last-child");
  same(await e(names), ["base", "overlay"]);
  await expect(
    'document.querySelector(".vjMix li:last-child button").ariaPressed==="true"',
  );
  same(takes(), before, "mixing only changes Preview");
  await expect(ready);
  await click(".vjSwitch .vjTake");
  await expect('!document.querySelector(".vjSwitch .vjTake")');
  same(takes(), before + 1);
  same(desk.shows.simple.layout.zones, [
    { ...cover, blend: "screen", opacity: 0.54 },
    base,
    plate,
  ]);
  const layoutPicker = 'document.querySelector(".vjBar select.destinations")';
  await expect(`!${layoutPicker}.disabled`);
  await e(`${layoutPicker}.focus()`);
  await key("ArrowDown");
  await expect(`${layoutPicker}.value==="orbit"`);
  await key("ArrowUp");
  await expect(`${layoutPicker}.value==="simple"`);
  const pick = async (id, active = id) => {
    await expect(`!${layoutPicker}.disabled`);
    await e(
      `{const s=${layoutPicker};s.value="${id}";s.dispatchEvent(new Event("change",{bubbles:true}))}`,
    );
    await expect(`${layoutPicker}.value==="${active}"`);
  };
  same(
    await e(
      `[...${layoutPicker}.options].slice(2).map(o=>[o.parentElement.label,o.text])`,
    ),
    [
      ["Full frame · Preview", "Quiet set"],
      ["Orbit · Preview", "Wide set"],
    ],
  );
  await pick("layout-1");
  await expect('!document.querySelector(".vjMix")');
  await expect(ready);
  await pick("layout-2");
  await expect(
    '!!document.querySelector(".vjLaptop") || [...document.querySelectorAll(".vjTabs button")].some(b=>b.textContent==="Laptop")',
  );
  await pick("simple", "layout-1");
  await pick("simple");
  await expect(ready);
  same(takes(), before + 1, "recalling a saved layout never changes Program");
}
