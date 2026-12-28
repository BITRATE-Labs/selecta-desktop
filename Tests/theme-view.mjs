import { contrast } from "../src/color-value.ts";
// Exercise theme and local logo settings using an isolated synthetic desk.
import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const { navigate, e, until, install, dispose, call, shot, size } =
  await openDesk("themes");
const scene =
  mock +
  `
{
  catalog.jumps=[-1,1,-4,4,-16,16,-64,64];
  window.byId=id=>document.querySelector('[data-id="'+id+'"]');
  window.button=text=>[...document.querySelectorAll("button")].find(b=>b.innerText.includes(text));
  window.choose=(selector,v)=>{
    const el=document.querySelector(selector);
    el.value=v; el.dispatchEvent(new Event("change",{bubbles:true}));
  };
  window.theme=()=>document.documentElement.dataset.theme;
  window.colorField=k=>getComputedStyle(document.documentElement).getPropertyValue("--desk-"+k).trim();
  window.contrasts=()=>{
    const ctx=document.createElement("canvas").getContext("2d",{willReadFrequently:true});
    function paint(color) {
      ctx.fillStyle=color;
      ctx.fillRect(0,0,1,1);
      return "#"+Array.from(ctx.getImageData(0,0,1,1).data.slice(0,3),v=>v.toString(16).padStart(2,"0")).join("");
    }
    return [".song.loaded .trackCell",".chHeading b",".deckNo",".quickParts button[aria-pressed=true]:enabled",".waveId",".liveLoadToggle span",".djAvatar"].flatMap(selector=>
      [...document.querySelectorAll(selector)].filter(el=>el.clientWidth&&el.clientHeight).map(el=>{
        let bg=paint("#000");
        const layers=[];
        for(let at=el;at;at=at.parentElement)layers.push(getComputedStyle(at).backgroundColor);
        for(const c of layers.reverse())bg=paint(c);
        return [selector,paint(getComputedStyle(el).color),bg];
      })
    );
  };
  window.sampleLogo=async()=>{
    const c=document.createElement("canvas");
    c.width=360;c.height=300;
    const ctx=c.getContext("2d");ctx.fillStyle="#ff6b90";ctx.fillRect(30,50,160,160);
    const b=await new Promise(done=>c.toBlob(done));
    const f=new File([b],"rectangle.png",{type:"image/png"});
    const data=new DataTransfer();
    data.items.add(f);
    const el=document.querySelector(".logoChoice input");
    el.files=data.files;
    el.dispatchEvent(new Event("change",{bubbles:true}));
  };
}`;
const readable = async () => {
  const samples = await e("contrasts()");
  const worst = Math.min(...samples.map(([, fg, bg]) => contrast(fg, bg)));
  console.log(
    await e("theme()"),
    samples.length,
    "color pairs, lowest contrast",
    worst.toFixed(2),
  );
  assert.ok(new Set(samples.map((row) => row[0])).size >= 6);
  assert.deepEqual(
    samples.filter(([, fg, bg]) => contrast(fg, bg) < 4.5),
    [],
  );
};
const settings = async () => {
  await until('!!button("File")');
  await e('button("File").click()');
  await until('!!button("Settings…")');
  await e('button("Settings…").click()');
  await until('!!byId("display.theme")');
};
const set = async (value) => {
  await e('choose(".themeChoice select","' + value + '")');
  await until(
    'JSON.parse(localStorage["test.settings"]).values["display.theme"]==="' +
      value +
      '"',
  );
};
const system = (value) =>
  call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value }],
  });
const close = async () => {
  await e('byId("settings-back").click()');
  await until('!document.querySelector("dialog[open]")');
};
try {
  await install(scene);
  await size(1366, 768);
  await system("light");
  await navigate("library=12");
  await until('!!byId("viewPrefs")');
  await delay(250);
  assert.equal(await e("theme()"), "dark");
  assert.equal(await e('colorField("base")'), "");
  await shot("default");
  await readable();
  await settings();
  await set("system");
  await until('theme()==="light"');
  await shot("general");
  await close();
  await delay(140);
  await shot("light");
  await readable();
  await system("dark");
  await until('theme()==="dark"');
  await system("light");
  await until('theme()==="light"');
  await settings();
  await set("light");
  await system("dark");
  await e(
    'byId("display.colors").querySelector(".settingLine button").click()',
  );
  await until('!!document.querySelector(".colorSettings")');
  await e('document.querySelector(".pickTone button").click()');
  await until('!!document.querySelector(".chooseColor")');
  await e('document.querySelector(".colorValues input").focus()');
  await call("Input.insertText", { text: "e0f3ea" });
  await e('document.querySelector(".chooseColor .primary").click()');
  await until('colorField("base")==="#e0f3ea"');
  await e("sampleLogo()");
  await until(
    'document.querySelector(".brand .titleImage")?.naturalWidth===160',
  );
  assert.equal(
    await e('localStorage["test.settings"].includes("data:image")'),
    false,
  );
  await shot("customize");
  await e('document.querySelector(".colorSettings .primary").click()');
  await close();
  await call("Page.reload");
  await until(
    'colorField("base")==="#e0f3ea" && document.querySelector(".brand .titleImage")?.naturalWidth===160',
  );
  await delay(150);
  await shot("custom");
  await readable();
  await settings();
  await set("dark");
  await until('theme()==="dark" && colorField("base")===""');
  await set("light");
  await until('colorField("base")==="#e0f3ea"');
  await e(
    'byId("display.colors").querySelector(".settingLine button").click()',
  );
  await until('!!document.querySelector(".colorSettings")');
  await e('document.querySelector(".colorSettings button.bare").click()');
  await until('colorField("base")==="#f7f9fc"');
  await e('document.querySelector(".logoChoice button:last-child").click()');
  await until('!document.querySelector(".brand .titleImage")');
  console.log(
    "System and fixed themes, color edits, local logo, reload and reset passed",
  );
} catch (err) {
  await shot("failed");
  throw err;
} finally {
  await dispose();
}
