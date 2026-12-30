import { controls } from "../web/cdp.mjs";

// Sample the packed Stage canvas itself, clear of selection handles and labels.
function picture(frame, visible) {
  return `(() => {
    const canvas=document.querySelector('${frame} iframe')?.contentDocument?.querySelector("canvas");
    if(!canvas) return false;
    const sample=document.createElement("canvas");
    sample.width=32;sample.height=18;
    const ctx=sample.getContext("2d");
    ctx.drawImage(canvas,0,0,32,18);
    const rgba=ctx.getImageData(0,0,32,18).data;
    let light=0, solid=0;
    for(let i=0;i<rgba.length;i+=4){
      if(rgba[i+1]>70 || rgba[i+2]>90) light++;
      if(rgba[i]===16 && rgba[i+1]===32 && rgba[i+2]===48 && rgba[i+3]===255) solid++;
    }
    return ${visible ? "light>50" : "solid===32*18"};
  })()`;
}

export async function checkVisibility({ suite, desk, open, asked }) {
  const { edge, e, same, expect, shot, resize } = suite;
  const { click, key } = controls(edge.page);
  const full = { rect: [0, 0, 1280, 720], inset: 0 };
  const base = { id: "base", content: "blank", color: "#102030", ...full };
  const reveal = {
    id: "reveal",
    content: "clip",
    src: "stripes.webm",
    mask: "aperture.webm",
    invertMask: true,
    maskFeather: 0.35,
    maskBias: 0.25,
    opacity: 0.95,
    opacityBand: "bass",
    opacityDepth: 0.3,
    blend: "screen",
    overlay: true,
    ...full,
  };
  const layout = { name: "Reveal", size: [1280, 720], zones: [base, reveal] };
  const hidden = { ...layout, zones: [base, { ...reveal, bypassed: true }] };
  desk.media = [reveal.src, reveal.mask];
  desk.logo = { src: null, mark: false, on: false, size: 1 };
  desk.savedLayouts = { revision: 0, items: [] };
  desk.library = {
    simple: {
      draft: layout,
      selected: ["base"],
      banks: [{ name: "Scenes", clips: desk.media }],
      bank: 0,
      tags: {},
    },
  };
  desk.shows.simple = { layout, revision: 101, fadeMs: 0 };
  const takes = () => asked.filter((v) => v.action === "take").length;
  const before = takes();
  const selected = () =>
    e(
      '[...document.querySelectorAll(".vlPick[aria-pressed=true] span")].map(x=>x.textContent)',
    );
  const press = (label) =>
    e(
      `[...document.querySelectorAll(".vjDesk>.vjBar button")].find(b=>b.textContent==="${label}").click()`,
    );
  const hide = '.vlList [aria-label="Hide layer reveal"]';
  const show = '.vlList [aria-label="Show layer reveal"]';
  const pick = ".vlItem:last-child .vlPick";
  const editor = '[data-agent="visuals.layout"]';
  const switcher = '[data-agent="visuals.switch"]';
  const checkMark = async (frame) => {
    // Only the plain backdrop is visible. The independent corner mark must
    // appear in Preview and Program, and its switch must clear it completely.
    desk.logo.mark = true;
    await expect(`(() => {
      const canvas=document.querySelector('${frame} iframe')?.contentDocument?.querySelector("canvas");
      if(!canvas)return false;
      const {width:w,height:h}=canvas;
      const data=canvas.getContext("2d").getImageData(w*.9,h*.8,w*.1,h*.2).data;
      return data.some((value,i)=>i%4===2 && value>150);
    })()`);
    desk.logo.mark = false;
    await expect(picture(frame, false));
  };
  const take = async () => {
    await expect('document.querySelector(".vlWork .vjTake")?.disabled===false');
    await click(".vlWork .vjTake");
    await expect('!document.querySelector(".vlWork .vjTake")');
  };
  await open(1440, 900);
  await click(editor);
  await expect(picture(".vlScene", true));
  same(await selected(), ["base"]);
  await expect(
    'document.querySelectorAll(".vlLayers .layerEye svg").length===2 && !document.querySelector(".vlLayers input")',
  );
  await click(hide);
  await expect(picture(".vlScene", false));
  await checkMark(".vlScene");
  same(await selected(), ["base"], "the eye leaves selection alone");
  await expect(
    `!!document.querySelector('${show}') && !document.querySelector('.vlZone[aria-label="Edit reveal"]')`,
  );
  await press("Undo");
  await expect(picture(".vlScene", true));
  await expect('!document.querySelector(".vlMultiple")');
  const ctrlPick = () =>
    e(
      `document.querySelector('${pick}').dispatchEvent(new MouseEvent("click",{bubbles:true,ctrlKey:true}))`,
    );
  await ctrlPick();
  same(await selected(), ["base", "reveal"]);
  await ctrlPick();
  same(await selected(), ["base"]);
  await e(
    `document.querySelector('${pick}').dispatchEvent(new MouseEvent("click",{bubbles:true,shiftKey:true}))`,
  );
  same(await selected(), ["base", "reveal"]);
  await click(pick);
  same(await selected(), ["reveal"]);
  await e(`document.querySelector('${hide}').focus()`);
  await key(" ");
  await expect(
    'document.querySelector(".vlHiddenLayer")?.textContent==="reveal hidden in Preview"',
  );
  await expect(picture(".vlScene", false));
  await shot("layer-visibility-hidden");
  await resize(760, 400);
  await expect(
    `innerWidth===760 && [".visualLayout",".vlList",".vlItem",".vlPick"].every(q=>{const el=document.querySelector(q);return el.scrollWidth<=el.clientWidth+1})`,
  );
  await expect(
    `[...document.querySelectorAll(".vlList .layerEye")].every(b=>{const r=b.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===b})`,
  );
  await shot("layer-visibility-min");
  await click('.vlList [aria-label="Hide layer base"]');
  await expect(
    'document.querySelectorAll(".vlList .layerEye[data-hidden=true]").length===2 && !document.querySelector(".vlZone")',
  );
  await expect(`(() => {
    const canvas=document.querySelector(".vlScene iframe")?.contentDocument?.querySelector("canvas");
    return canvas && canvas.getContext("2d").getImageData(1,1,1,1).data.join(",")==="5,8,12,255";
  })()`);
  await click('.vlList [aria-label="Show layer base"]');
  await expect(picture(".vlScene", false));
  await resize(1440, 900);
  await press("Save draft");
  await expect(
    '[...document.querySelectorAll(".vjDesk>.vjBar button")].some(b=>b.textContent==="Saved")',
  );
  desk.library = asked.findLast((v) => v.action === "save").library;
  same(desk.library.simple.draft, hidden);
  same(desk.library.simple.selected, ["reveal"]);
  await open(1440, 900);
  await expect(
    "!!document.querySelector('.vjMix [aria-label=\"Show layer reveal\"]')",
  );
  await expect(picture(".vjLeft>.vjFrame", true));
  await click(editor);
  await expect(picture(".vlScene", false));
  same(await selected(), ["reveal"]);
  same(takes(), before, "hiding, saving and reopening only affect Preview");
  same(desk.shows.simple.layout, layout);
  await take();
  same(takes(), before + 1);
  same(desk.shows.simple.layout, hidden);
  await click(switcher);
  await expect(picture(".vjLeft>.vjFrame", false));
  await checkMark(".vjLeft>.vjFrame");
  await click(editor);
  await click(show);
  await expect(picture(".vlScene", true));
  same(desk.shows.simple.layout, hidden);
  await shot("layer-visibility-restored");
  await take();
  same(takes(), before + 2);
  same(
    desk.shows.simple.layout,
    layout,
    "showing preserves the entire mask and mix",
  );
  const picker = 'document.querySelector(".vjBar select.destinations")';
  await expect(`!${picker}.disabled`);
  await e(`${picker}.focus()`);
  await key("ArrowDown");
  await expect(`${picker}.value==="orbit"`);
  await expect(
    'document.querySelectorAll(".vlList .layerEye").length===12 && !document.querySelector(\'.vlList [aria-label="Hide layer dmx"]\')',
  );
  await click('.vlList [aria-label="Hide layer tv-front"]');
  await expect(
    "!!document.querySelector('.vlList [aria-label=\"Show layer tv-front\"]') && !document.querySelector('.vlZone[aria-label=\"Edit tv-front\"]')",
  );
  same(takes(), before + 2, "surface visibility is also private");
}
