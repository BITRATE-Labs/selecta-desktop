import { readFileSync } from "node:fs";
import { controls } from "../web/cdp.mjs";
import { DEFAULT_DMX } from "../src/dmx.ts";

// Uses the same desk and muted Program renderer as the other Visuals checks.
// No connection to a streaming service or venue.
export async function checkLighting({
  suite,
  desk,
  open,
  asked,
  says,
  token,
  lighting,
}) {
  const { edge, e, expect, same, ok, shot, resize } = suite;
  const { click } = controls(edge.page);
  const start = asked.length;
  const layout = JSON.parse(
    readFileSync(new URL("../src/stage-orbit.json", import.meta.url)),
  );
  layout.zones = [
    {
      id: "tv-front",
      rect: [0, 0, 1712, 1080],
      content: "blank",
      color: "#385078",
    },
    layout.zones.at(-1),
  ];
  desk.shows = { orbit: { revision: 1, layout, fadeMs: 0 } };
  desk.library = {};
  desk.media = [];
  await open(1440, 900);
  const tab = 'button[aria-label="Orbit DMX"]';
  const toggle = ".lightingHeader button";
  const venue = async (value) => {
    await e(`{const s=document.querySelector("select.destinations");s.value="${value}";
      s.dispatchEvent(new Event("change",{bubbles:true}))}`);
    await expect(
      `document.querySelector("select.destinations").value==="${value}"`,
    );
  };
  await venue("simple");
  same(await e(`!!document.querySelector('${tab}')`), false);
  await venue("orbit");
  await click(tab);
  await expect(`document.querySelector('${toggle}')?.disabled===false`);
  // No script, restored look or preview may arm the feed.
  await e(`document.querySelector('${toggle}').click()`);
  await click(".lightingPalette button:nth-child(4)");
  await click(".lightingDesk fieldset:nth-of-type(2) button:nth-child(3)");
  await e(`{
    const input=document.querySelector(".lightingLooks input");
    input.focus();
  }`);
  await edge.page.call("Input.insertText", { text: "Evening" });
  await click(".lightingLooks form button");
  await expect('!!document.querySelector(".lightingSaved")');
  await click(".lightingPalette button:first-child");
  await click(".lightingSaved button:first-child");
  await expect(
    'document.querySelector(".lightingPalette button:nth-child(4)").ariaPressed==="true"',
  );
  same(
    asked.slice(start).filter((v) => v.action === "dmx"),
    [],
  );
  await e(`{
    const frame = document.createElement("iframe");
    frame.id="packedOutput";
    frame.style="position:fixed;left:0;top:0;border:0;opacity:0;pointer-events:none;width:1280px;height:720px";
    frame.src=location.origin+${JSON.stringify(token)}+"?live=orbit";
    document.body.append(frame);
    window.cells=(row=0)=>{
      const c=frame.contentDocument?.querySelector("canvas");
      if (!c || c.width!==frame.clientWidth || c.height!==frame.clientHeight) return [];
      const scale=c.width/1920;
      const bytes=c.getContext("2d").getImageData(0, Math.floor((8+row*16)*scale), c.width, 1).data;
      return Array.from({length:14},(_,i)=>bytes[Math.floor((1704+i*16)*scale)*4]);
    };
  }`);
  await expect("cells()[0]===56 && cells()[1]===0");
  const on = await says("dmx", () => click(toggle));
  same(on.state, { ...DEFAULT_DMX, enabled: true, theme: 3, motion: 2 });
  const signal = "cells()[1]===204 && cells()[13]===153";
  await expect(signal);
  const row = await e("cells()");
  same(row.slice(0, 3), [56, 204, 51]);
  same(row.slice(5), [43, 128, 43, 149, 43, 255, 0, 102, 153]);
  ok([24, 231].includes(row[3]));
  await expect(`cells()[3]===${255 - row[3]}`);
  await shot("orbit-lighting");
  await resize(1100, 720);
  await expect(
    'document.querySelector(".lightingDesk").scrollWidth<=document.querySelector(".lightingDesk").clientWidth',
  );
  await shot("orbit-lighting-small");
  await resize(1440, 900);
  await e(
    'document.querySelector("#packedOutput").style.cssText+=";width:1920px;height:1080px"',
  );
  await expect(signal);
  await click(".lightingPalette button:nth-child(2)");
  await expect("cells()[8]===64");
  lighting.stalled = true;
  await expect("cells()[1]===0 && cells()[13]===0");
  lighting.review = true;
  lighting.stalled = false;
  await expect("cells()[1]===0");
  lighting.review = undefined;
  await expect(signal);
  await click('[data-agent="visuals.close"]');
  await expect('!!document.querySelector(".vjDesk.vjHidden")');
  await expect(signal);
  const stop = await says("dmx", () => click("button.vjStopWindow"));
  same(stop.state, null);
  await expect("cells()[1]===0");
  await click('[data-agent="visuals.open"]');
  await expect(`!!document.querySelector('.vjDesk:not(.vjHidden) ${toggle}')`);
  await click(toggle);
  await expect(signal);
  await venue("simple");
  await expect("cells()[1]===0");
  await expect(`!document.querySelector('${tab}')`);
  await venue("orbit");
  if (!(await e('!!document.querySelector(".lightingDesk")'))) await click(tab);
  await expect(`document.querySelector('${toggle}')?.textContent==="Send DMX"`);
  await click(".lightingSaved button:last-child");
  await click(".lightingSaved button:first-of-type");
  await expect('!!document.querySelector(".lightingSaved button[aria-label]")');
  await click(".lightingSaved button:last-child");
  await click(".lightingSaved button:last-child");
  await expect('!document.querySelector(".lightingSaved")');
  await checkPatch(suite);
  await e('document.querySelector("#packedOutput").remove()');
}

async function checkPatch({ edge, e, expect, resize, shot, same }) {
  const { click } = controls(edge.page);
  const toggle = ".lightingHeader button";
  const patch = {
    name: "Stage",
    id: 25,
    format: "selecta-lights",
    version: 1,
    groups: [
      {
        bank: "Beams",
        name: "Sweep",
        controls: [
          { channel: 1, label: "Travel", min: -1, max: 1, initial: 0 },
        ],
      },
      {
        bank: "Floor",
        name: "Glow",
        controls: [
          {
            channel: 360,
            label: "Pattern",
            options: ["In", "Out"],
            initial: 0,
          },
        ],
      },
    ],
  };
  const load = async (data) =>
    e(`{
    const input=document.querySelector(".lightingPicker input[type=file]");
    const files=new DataTransfer();
    files.items.add(new File([${JSON.stringify(JSON.stringify(data))}],"lights.json",{type:"application/json"}));
    input.files=files.files;
    input.dispatchEvent(new Event("change",{bubbles:true}));
  }`);
  await load({ ...patch, id: 0 });
  await expect('!!document.querySelector(".lightingPicker [role=alert]")');
  await load(patch);
  await expect(
    'document.querySelectorAll(".lightingGroups button").length===2',
  );
  await e(`{
    const f=document.querySelector(".lightingChannel input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(f,"0");
    f.dispatchEvent(new Event("input",{bubbles:true}));
    document.querySelector(".lightingBanks input[type=search]").focus();
  }`);
  await edge.page.call("Input.insertText", { text: "floor pattern" });
  await expect(
    'document.querySelectorAll(".lightingGroups button").length===1',
  );
  await click(".lightingChannel .lightingOptions button:last-child");
  same(await e("cells(6)[1]"), 0);
  await click(toggle);
  await expect('!document.querySelector(".lightingFile button")');
  const packed =
    "cells(6)[1]===215 && cells(6)[2]===40 && cells(7)[1]===224 && cells(7)[2]===0 && cells(66)[11]===224 && cells(66)[12]===191";
  await expect(packed);
  await resize(1100, 720);
  await expect(
    'document.querySelector(".lightingDesk").scrollWidth<=document.querySelector(".lightingDesk").clientWidth',
  );
  await shot("orbit-lighting-profile");
  await e(
    'Object.assign(document.querySelector("#packedOutput").style,{width:"1280px",height:"720px"});true',
  );
  await expect(packed);
  await click(".lightingChannel button[aria-label]");
  await expect("cells(66)[11]===0 && cells(7)[1]===224");
  await click(".lightingPicker .lightingOptions button:last-child");
  await expect("cells(6)[1]===0 && cells(7)[1]===0 && cells()[1]===204");
  await click(toggle);
  await expect("cells()[1]===0");
  await click(".lightingFile button:last-child");
  await expect('!document.querySelector(".lightingBanks")');
}
