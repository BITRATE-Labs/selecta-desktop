import { controls } from "../web/cdp.mjs";

// Use real pointer capture and keyboard input on a saved, pre-layer mark.
export async function checkLayerEdit({ suite, desk, open, asked, says }) {
  const { call, e, edge, expect, same, ok, shot, resize } = suite;
  const { click, hover, key } = controls(edge.page);
  const base = {
    id: "base",
    content: "blank",
    color: "#121314",
    rect: [0, 0, 1280, 720],
    inset: 0,
  };
  const strip = {
    id: "strip",
    content: "waveform",
    overlay: true,
    rect: [0, 20, 1280, 128],
    inset: 0,
  };
  const layout = { name: "Overlays", size: [1280, 720], zones: [base, strip] };
  desk.media = [];
  desk.shows = { simple: { layout, revision: 1, fadeMs: 0 } };
  desk.library = {
    simple: {
      draft: layout,
      selected: ["base"],
      bank: 0,
      banks: [{ name: "Test", clips: [] }],
      tags: {},
    },
  };
  desk.logo = { src: null, mark: true, on: false, size: 1 };
  const from = asked.length;
  const actions = (kind) => asked.slice(from).filter((v) => v.action === kind);
  const editor = '[data-agent="visuals.layout"]';
  const row = (id) =>
    '.vlItem:has([aria-label="Hide layer ' + id + '"]) .vlPick';
  const press = (scope, name) =>
    e(
      `[...document.querySelectorAll('${scope} button')].find(b=>b.textContent==='${name}').click()`,
    );
  const bar = (name) => press(".vjDesk>.vjBar", name);
  const selected = () =>
    e(
      '[...document.querySelectorAll(".vlPick[aria-pressed=true] span")].map(el=>el.innerText)',
    );
  const mark = '.vlZone[aria-label="Edit Selecta"]';
  const dialog = "dialog[open]";
  const closed =
    '!document.querySelector("dialog[open]") && !!document.querySelector(".vjDesk:not(.vjHidden) .vlInspector")';
  const picture = (which, selector = ".vlScene") => `(()=>{
    const c=document.querySelector('${selector} iframe')?.contentDocument?.querySelector("canvas");
    if(!c)return false;
    const shown=(x,y,w,h)=>c.getContext("2d").getImageData(x*c.width,y*c.height,w*c.width,h*c.height).data.some((n,i)=>i%4===2 && n>135);
    return shown(.9,.8,.1,.2)===${which === "corner"} && shown(.18,.24,.66,.52)===${which === "moved"};
  })()`;
  async function drag(target, dx, dy) {
    const { x, y } = await hover(target);
    const send = (type, x, y) =>
      call("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        pointerType: "mouse",
        clickCount: 1,
      });
    await send("mousePressed", x, y);
    await send("mouseMoved", x + dx, y + dy);
    await send("mouseReleased", x + dx, y + dy);
  }
  await suite.open(1440, 900);
  await e('localStorage.setItem("selecta-monitor-venue","simple")');
  await open(1440, 900);
  await click(editor);
  await expect(picture("corner"));
  await click(row("strip"));
  const field = (label, control) =>
    `[...document.querySelectorAll(".vlInspector label")].find(el=>el.textContent.startsWith("${label}"))?.querySelector("${control}")`;
  const background = field("Background", "input");
  const display = field("Display", "select");
  await expect(background + '.value==="1"');
  await e(
    `(()=>{const el=${display}; el.value="mix";el.dispatchEvent(new Event("change",{bubbles:true}))})()`,
  );
  await expect(background + '.value==="0"');
  const alignment = field("Alignment", "select");
  await expect(alignment + '.value==="center"');
  await e(
    `(()=>{const el=${alignment};el.value="bottom";el.dispatchEvent(new Event("change",{bubbles:true}))})()`,
  );
  await expect(alignment + '.value==="bottom"');
  const names = field("Track names", "input");
  await expect(names + ".checked===false && !" + field("Name size", "input"));
  await e(names + ".click()");
  await expect(names + ".checked && !!" + field("Name size", "input"));
  await e(field("Name size", "input") + ".focus()");
  await key("End");
  await expect(field("Name size", "input") + '.value==="1.5"');
  await shot("wave-names");
  await e(names + ".click()");
  await expect(names + ".checked===false");
  await e(
    background + '.scrollIntoView({block:"center"});' + background + ".focus()",
  );
  await key("End");
  await expect(background + '.value==="1"');
  await key("Home");
  await expect(background + '.value==="0"');
  await expect(field("Opacity", "input") + '.value==="1"');
  await shot("wave-background");
  await click(mark);
  same(await selected(), ["Selecta"]);
  const width = () => e("Number(" + field("Width", "input") + ".value)");
  const initial = await width();
  await drag(mark, -325, -180);
  await expect(picture("moved"));
  await drag(mark + " i", 55, 51);
  ok(
    (await width()) > initial + 40,
    "the resize grip edits the mark rectangle",
  );
  await expect(picture("moved"));
  await shot("editable-mark");
  await click('.vlList [aria-label="Hide layer Selecta"]');
  await expect(picture("off"));
  await bar("Undo");
  await expect(picture("moved"));
  const saved = await says("save", () => bar("Save draft"));
  desk.library = saved.library;
  const draft = saved.library.simple.draft;
  same(draft.cornerMark, false);
  same(draft.zones[1], {
    ...strip,
    waveStyle: "mix",
    waveBackground: 0,
    waveAlign: "bottom",
    trackNames: false,
    titleScale: 1.5,
  });
  same(
    draft.zones.map((z) => z.content),
    ["blank", "waveform", "mark"],
  );
  same(draft.zones[2].rect[2], await width());
  await open(1440, 900);
  await expect(picture("corner", ".vjLeft>.vjFrame"));
  await click(editor);
  await expect(picture("moved"));
  same(await selected(), ["Selecta"]);
  await e(field("Width", "input") + ".focus()");
  await key("Delete");
  await expect(closed);
  await click(row("Selecta"));
  await key("Delete");
  await expect(
    'document.querySelector("dialog[open] p")?.textContent.includes("Selecta") && document.activeElement.textContent==="Cancel"',
  );
  await shot("remove-layer");
  await key("Escape");
  await expect(closed);
  same(await selected(), ["Selecta"]);
  same(draft.zones[2].rect[2], await width());
  await expect(picture("moved"));
  await e(
    `document.querySelector('${row("strip")}').dispatchEvent(new MouseEvent("click",{bubbles:true,ctrlKey:true}))`,
  );
  await key("Backspace");
  await expect(
    'document.querySelector("dialog[open] p")?.textContent.includes("Selecta, strip")',
  );
  await click(dialog + " .line button:first-child");
  await expect(closed);
  same(await selected(), ["strip", "Selecta"]);
  await click(row("Selecta"));
  await resize(760, 400);
  await press(".vlInspector", "Remove layer");
  await expect('!!document.querySelector("dialog[open] .vlDelete")');
  await shot("remove-layer-min");
  await click(dialog + " .vlDelete");
  await expect(picture("off"));
  same(await e('document.querySelectorAll(".vlItem").length'), 2);
  await resize(1440, 900);
  await press(".vlList", "Selecta mark");
  await expect(picture("corner"));
  same(await e('document.querySelectorAll(".vlItem").length'), 3);
  await bar("Undo");
  await expect(picture("off"));
  await bar("Undo");
  await expect(picture("moved"));
  same(actions("take"), []);
  same(actions("logo"), []);
  same(desk.shows.simple.layout, layout);
  await expect('document.querySelector(".vlWork .vjTake")?.disabled===false');
  const take = await says("take", () => click(".vlWork .vjTake"));
  same(take.layout, draft);
  await click('[data-agent="visuals.switch"]');
  await expect(picture("moved", ".vjLeft>.vjFrame"));
  same(actions("take").length, 1);
}
