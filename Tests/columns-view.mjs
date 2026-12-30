// The library's columns: the menu in its three groups, what Color, Source and
// Format show, and a saved pane from before some columns went. Headless Edge,
// fake backend. Run `npx vite build` first.
// Usage: node Tests/columns-view.mjs [png folder]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
const temp = mkdtempSync(join(tmpdir(), "selecta-columns-"));
const shots = resolve(process.argv[2] ?? temp);
mkdirSync(shots, { recursive: true });
const server = await serve(resolve("dist"));
const store = "selecta-desktop.browser.2";
// Of each five tracks one is from Serato, three from Rekordbox and one from a
// folder.
const source = `${mock}
{const {invoke}=window.__TAURI_INTERNALS__;
 const formats=[["MP3 File","320","44100"],["WAV File","1411","44100","16"],["FLAC File","0","96000","24"],["M4A File","256","44100"],["MP3 File","243","44100"],["AIFF File","2116","44100","24"]];
 const colours=["","Red","Aqua","","0xFFA500","Purple","","Green","Blue","Yellow","Pink"];
 window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  const r=await invoke(cmd,a);
  if(a?.req?.cmd!=="library")return r;
  const {catalog}=structuredClone(r),link=()=>({file:"x",stamp:"1",items:{},missing:0,skipped_refs:0,lists:[]});
  const serato=link();
  const songs=r.songs.map((s,i)=>{
   if(i>60)return s;
   const [Kind,BitRate,SampleRate,BitsPerSample]=formats[i%6];
   const fields={Kind,BitRate,SampleRate,Colour:colours[i%11],Genre:["Drum & Bass","House","Techno"][i%3],Label:"Label "+i%7,Year:String(2015+i%11),TotalTime:String(200+i*7),Rating:String(i%6),...(BitsPerSample&&{BitsPerSample}),...(i%4===0&&{Mix:"Extended Mix"}),...(i===2&&{Mix:"Example Extended Mix"})};
   const item={fields,cues:[],tempos:[],markers:[],issue:""};
   if(i%5===0)serato.items[s.id]=item;else if(i%5<4)catalog.linked.items[s.id]=item;
   return {...s,meta:fields};});
  catalog.collections={serato:{link:serato,ids:{}}};
  return {...r,songs,catalog};}}`;
let edge;
try {
  edge = await browser(join(temp, "profile"), shots, ["--mute-audio"]);
  const { call, evaluate: e, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source });
  const until = async (test) => {
    for (let n = 0; n < 500; n++) {
      if (await e(test)) return;
      await delay(40);
    }
    await shot("timeout");
    throw Error("Timed out: " + test);
  };
  const open = async (change = "", width = 1440, scale = 1) => {
    await call("Emulation.setDeviceMetricsOverride", {
      width,
      height: (width * 9) / 16,
      deviceScaleFactor: scale,
      mobile: false,
    });
    // The old page saves its panes on the way out.
    const { identifier } = await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `{const k="${store}";${change}}`,
    });
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?empty&linked&clean`,
    });
    await until(`document.querySelectorAll("[data-track]").length>3`);
    await call("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await delay(500);
  };
  const click = async (selector) => {
    await e(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await delay(250);
  };
  const pane = '[data-pane="0"] ';
  const heads = () =>
    e(
      `[...document.querySelectorAll('${pane}.songHead [data-id^="sort-"]')].map(b=>b.innerText.trim())`,
    );
  const column = (name) =>
    e(
      `[...document.querySelectorAll('${pane}.song')].slice(0,12).map(r=>{const c=r.querySelector(".${name}");return c.innerText.trim()||c.querySelector("[data-hint]")?.dataset.hint||""})`,
    );
  const standard = ["#", "Title", "Artist", "BPM", "Key", "Time", "Genre"];

  await open("localStorage.removeItem(k);");
  assert.deepEqual(await heads(), standard);
  await click(pane + "[data-id=columns]");
  assert.deepEqual(
    await e(
      `[...document.querySelectorAll(".fieldChoices")].map(g=>g.innerText.split("\\n").map(t=>t.trim()).filter(Boolean).join(", "))`,
    ),
    [
      "Track, # Position, Artist, BPM, Key, Time, Genre, Label, Album, Year",
      "Your info, Note, Color, Rating, Plays, Last played, Date added, Cue count, Grouping",
      "File, Source, Format, Location",
    ],
  );
  for (const k of ["colour", "from", "kind"]) {
    if (!(await e(`!!document.querySelector("[data-id=field-${k}]")`)))
      await click(pane + "[data-id=columns]");
    await click(`[data-id=field-${k}]`);
  }
  assert.deepEqual(await heads(), [...standard, "Color", "Source", "Format"]);
  await shot("columns-menu-1440");
  await click("[data-id=close-columns]");
  await shot("columns-list-1440");
  assert.deepEqual((await column("title")).slice(0, 3), [
    "Track 00000",
    "Track 00001",
    "Track 00002 (Example Extended Mix)",
  ]);
  const version = await e(
    `(()=>{const rows=document.querySelectorAll('${pane}.song');const mix=rows[2].querySelector('.trackVersion');return {aria:rows[0].getAttribute("aria-label"),label:mix.textContent.trim(), muted:getComputedStyle(mix).color!==getComputedStyle(mix.parentElement).color};})()`,
  );
  assert.match(version.aria, /Track 00000 \(Extended Mix\)/);
  assert.deepEqual(
    [version.label, version.muted],
    ["(Example Extended Mix)", true],
  );
  assert.deepEqual((await column("kind")).slice(0, 6), [
    "MP3 320",
    "WAV 44.1",
    "FLAC 96/24",
    "AAC 256",
    "MP3 243",
    "AIFF 44.1/24",
  ]);
  assert.deepEqual((await column("colour")).slice(0, 5), [
    "",
    "Red",
    "Aqua",
    "",
    "Orange",
  ]);
  assert.deepEqual((await column("from")).slice(0, 5), [
    "Serato",
    "Rekordbox",
    "Rekordbox",
    "Rekordbox",
    "Folders",
  ]);
  const settle = `!document.querySelector('[data-pane="0"][aria-busy=true]')`;
  await click(pane + "[data-id=sort-from]");
  await until(settle);
  assert.equal((await column("from"))[0], "Folders");
  await click(pane + "[data-id=sort-colour]");
  await until(settle);
  assert.equal((await column("colour"))[0], "Aqua");

  // 0.8.0 saved the columns of every pane: they give way to the defaults once.
  // Its other choices stay.
  const old = (sort) => `{const v=JSON.parse(localStorage[k]);
    localStorage.removeItem(k+".state");
    localStorage.removeItem("test.settings");
    Object.assign(v.panes[0],{columns:undefined,fields:["artist","key","bpm","source","plays","edit","kind"],sort:{by:"${sort}",desc:true},search:"track",sizes:{artist:200,source:90}});
    localStorage[k]=JSON.stringify(v)}`;
  await open(old("edit"));
  assert.deepEqual(await heads(), standard);
  const sorted = () =>
    e(
      `document.querySelector('${pane}[data-sort$=ending]').dataset.id+" "+document.querySelector('${pane}.search input').value`,
    );
  assert.equal(await sorted(), "sort-order track");
  await open(old("bpm"));
  assert.equal(await sorted(), "sort-bpm track");
  // Columns the DJ changes are kept.
  await click(pane + "[data-id=columns]");
  await click("[data-id=field-plays]");
  await click("[data-id=field-order]");
  const chosen = ["Title", ...standard.slice(2), "Plays"];
  assert.deepEqual(await heads(), chosen);
  await open("");
  assert.deepEqual(await heads(), chosen);
  await click(pane + "[data-id=columns]");
  await click("[data-id=fit-columns]");
  await delay(200);
  assert.deepEqual(await heads(), standard);

  await open(
    "localStorage.removeItem(k);localStorage.removeItem('test.settings');",
    1920,
    2,
  );
  await click(pane + "[data-id=columns]");
  for (const k of ["colour", "from", "kind"])
    await click(`[data-id=field-${k}]`);
  await shot("columns-menu-4k");
  await click("[data-id=close-columns]");
  await shot("columns-list-4k");
  assert.deepEqual(edge.logs, []);
  console.log("Columns: groups, formats, colours, sources and saved panes");
} finally {
  await edge?.close();
  server.close();
  try {
    rmSync(temp, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 200,
    });
  } catch {
    /* Edge can hold its profile a little longer. Keep the real result. */
  }
}
