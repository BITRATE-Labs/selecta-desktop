// The row of playlist sources, used as a DJ would: mouse, keys, a controller,
// an agent and Ctrl+K, alone and in a room. Headless Edge, fake backend.
// Run `npm run build` first.
// Usage: node Tests/source-row-view.mjs [png folder] [site]
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser, serve } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
const temp = mkdtempSync(join(tmpdir(), "selecta-row-"));
const shots = resolve(process.argv[2] ?? temp);
mkdirSync(shots, { recursive: true });
const server = await serve(resolve(process.argv[3] ?? "dist"));
let edge;
let checks = 0;
const same = (...values) => (checks++, assert.deepEqual(...values));
const store = "selecta-desktop.browser.2";
try {
  edge = await browser(join(temp, "profile"), shots, [
    "--mute-audio",
    "--disable-gpu",
  ]);
  const { call, evaluate: e, shot } = edge.page;
  await call("Page.enable");
  await call("Page.addScriptToEvaluateOnNewDocument", { source: mock });
  await call("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const until = async (test) => {
    for (let n = 0; n < 250; n++) {
      if (await e(test)) return;
      await delay(40);
    }
    await shot("timeout");
    console.log(edge.logs.slice(0, 5).join("\n").slice(0, 2000));
    throw Error("Timed out: " + test);
  };
  const open = async (query, keep = false) => {
    // The old page saves its panes on the way out, so clear them on the way in.
    const added = await call("Page.addScriptToEvaluateOnNewDocument", {
      source: keep ? "" : `localStorage.removeItem("${store}")`,
    });
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?empty${query}`,
    });
    await until(`!!document.querySelector("#sources-0 [data-source=all]")`);
    if (query.includes("linked"))
      await until(`document.querySelectorAll("[data-track]").length>3`);
    await call("Page.removeScriptToEvaluateOnNewDocument", added);
    await delay(400);
  };
  const linked = "&linked&clean&more&own";
  const party = async (count) => {
    await open(linked + "&people=" + count);
    await e("sharePeople()");
    await until("lent.length===0");
    await delay(200);
  };
  const width = async (px) => {
    await e(`(()=>{document.querySelector("#try")?.remove();const s=document.createElement("style");s.id="try";
      s.textContent=".paneBody{--side:${px}px!important}";document.head.append(s)})()`);
    await delay(300);
  };
  const click = async (selector) => {
    await e(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await delay(150);
  };
  const pick = (key) => click(`#sources-0 .sourceRow [data-pick="${key}"]`);
  const alex = "room-dj:dj-2:Alex";
  const jonas = "room-dj:dj-4:Jonas";
  const codes = { ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27 };
  const press = async (key, modifiers = 0) => {
    const windowsVirtualKeyCode = codes[key] ?? key.toUpperCase().charCodeAt(0);
    const code = codes[key] ? key : "Key" + key.toUpperCase();
    for (const type of ["rawKeyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type,
        key,
        code,
        modifiers,
        windowsVirtualKeyCode,
      });
    await delay(120);
  };
  const field = `document.querySelector("[data-id=list-search-0]")`;
  const type = async (text) => {
    await e(
      `(()=>{const i=${field};i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event("input",{bubbles:true}))})()`,
    );
    await delay(200);
  };
  const row = () =>
    e(
      `[...document.querySelectorAll("#sources-0 .sourceRow button")].map(b=>b.dataset.pick??b.textContent)`,
    );
  const at = () =>
    e(
      `document.querySelector('#sources-0 .sourceRow [aria-pressed="true"]')?.dataset.pick`,
    );
  const rows = (n = 99) =>
    e(
      `[...document.querySelectorAll("#sources-0 .sourceItem")].slice(0,${n}).map(r=>r.innerText.trim().replace(/\\s*\\n\\s*/g," | "))`,
    );
  const indents = () =>
    e(
      `[...document.querySelectorAll("#sources-0 .sourceItem")].map(r=>r.textContent+" "+parseFloat(r.style.paddingLeft))`,
    );
  const chosen = () =>
    e(
      `document.querySelector('#sources-0 [data-source][aria-pressed="true"]')?.dataset.source`,
    );

  // One source: the old heading, and the tree as it was.
  await open("");
  same(await row(), []);
  same(
    await e(`document.querySelector("#sources-0 .listHeading").textContent`),
    "Playlists",
  );
  same(await rows(), ["Folders", "My tracks"]);

  // Alone: every playlist of the DJ's own, then a little of the rest.
  await open(linked);
  same(await row(), ["", "you", "xml", "beatport", "paths"]);
  const all = await rows();
  same(all.slice(0, 3), ["Friday night", "Warm up", "Peak time"]);
  same(all.slice(13, 19), [
    "Requests",
    "Rekordbox | 600",
    "All Rekordbox",
    "Year 0",
    "Year 1",
    "Beatport | 4",
  ]);
  // The row is no higher than the heading and as many playlists fit.
  const top = `document.querySelector("#sources-0 .sourcesWindow").getBoundingClientRect().top-document.querySelector("#sources-0").getBoundingClientRect().top`;
  const height = await e(top);
  console.log("The first playlist starts at " + height + " px");
  same(height <= 96, true);
  await shot("alone");

  // Flat from the left edge. Only real folders indent.
  await pick("xml");
  same((await indents()).slice(0, 3), [
    "All Rekordbox 0",
    "Year 0 0",
    "Year 1 0",
  ]);
  // Scrolled down, a short source leaves every button where it was.
  await e(
    `document.querySelectorAll("#sources-0 .sourceBranch").forEach(b=>b.click())`,
  );
  await delay(150);
  await e(`document.querySelector("#sources-0").scrollTop=400`);
  await delay(150);
  const buttonTop = () =>
    e(
      `document.querySelector('#sources-0 [data-pick="paths"]').getBoundingClientRect().y`,
    );
  const still = await buttonTop();
  await pick("paths");
  same(await buttonTop(), still);
  await pick("xml");
  await e(
    `document.querySelectorAll("#sources-0 .sourceBranch").forEach(b=>b.click())`,
  );
  // Remembered for this pane, and not for the other.
  await delay(200);
  await open(linked, true);
  same(await at(), "xml");
  same(
    await e(
      `document.querySelector('#sources-1 .sourceRow [aria-pressed="true"]').dataset.pick`,
    ),
    "",
  );

  // Arrows in the empty field and on the row, round the ends.
  await e(`${field}.focus()`);
  await press("ArrowRight");
  same(await at(), "beatport");
  same(await e(`document.activeElement===${field}`), true);
  await press("ArrowLeft");
  await press("ArrowLeft");
  same(await at(), "you");
  await e(
    `document.querySelector('#sources-0 .sourceRow [aria-pressed="true"]').focus()`,
  );
  await press("ArrowLeft");
  await press("ArrowLeft");
  same(await at(), "paths");
  same(await e("document.activeElement.dataset.pick"), "paths");
  // With text in it, the arrows belong to the text.
  await type("fri");
  await press("ArrowRight");
  await press("Escape");
  same(await at(), "paths");

  // Ctrl+K switches to the source of what it opens.
  await press("k", 2);
  await until(`document.activeElement?.dataset.id==="quick-find"`);
  await call("Input.insertText", { text: "Set 433" });
  await delay(200);
  await press("Enter");
  await until(
    `document.querySelector('#sources-0 [aria-pressed="true"][data-source]')?.textContent==="Set 433"`,
  );
  same(await at(), "xml");

  // The knob: down to a source, in, and back out where it was.
  await open("&linked&clean&own&more");
  const knob = async (op, value = 1) => {
    await e(
      `void(snap.navigation=[${JSON.stringify({ op, side: 0, value })}])`,
    );
    await until("!snap.navigation");
    await delay(120);
  };
  const aimed = () =>
    e(
      `(()=>{const a=document.querySelector("#sources-0 .aimed");return a?.dataset.section??a?.textContent})()`,
    );
  await knob("backview");
  for (let i = 0; i < 15; i++) await knob("browse");
  same([await aimed(), await chosen()], ["xml", "mine-14"]);
  await shot("knob");
  await knob("load");
  same([await at(), await aimed()], ["xml", undefined]);
  await knob("browse");
  same(await chosen(), "xml");
  // Folders are on the way: a press opens one, and another closes it.
  await knob("browse", 4);
  same([await aimed(), await chosen()], ["Year 3", "xml"]);
  await knob("load");
  await knob("browse");
  same(await aimed(), "Month 0");
  // The library changes in the background. The knob stays where it is.
  await e("snap.generation++;snap.token++");
  await delay(400);
  await knob("load");
  await knob("browse");
  same([await aimed(), await chosen()], [undefined, "rk-list-180"]);
  await knob("browse", -1);
  same(await aimed(), "Month 0");
  await knob("load");
  same(await e(`!!document.querySelector("[data-source=rk-list-180]")`), false);
  await knob("backview");
  same([await at(), await aimed()], ["", "xml"]);
  await knob("browse");
  same(await chosen(), "xml");
  // On to a name and back to the same list: its tracks still load.
  await knob("browse", -2);
  await knob("browse");
  await knob("browse", -1);
  same([await aimed(), await chosen()], [undefined, "mine-14"]);
  await knob("load");
  same(await e(`!document.querySelector(".controllerTree")`), true);
  await knob("load");
  // The fake desk refuses the track, so it did get as far as the deck.
  await until(
    `document.body.textContent.includes("Deck 1 cannot load a track right now")`,
  );

  // Three people: short sections, own playlists first.
  await party(3);
  await width(200);
  same(await row(), [
    ...["", "you", alex, "room-dj:dj-3:Mira", jonas],
    ...["xml", "beatport", "paths"],
  ]);
  same(await rows(8), [
    "My playlists | 14",
    ...["Friday night", "Warm up", "Peak time"],
    ...["Alex | 17", "All tracks", "Warm up", "Peak time"].map((r) =>
      r.replace("Alex", "A | Alex"),
    ),
  ]);
  await shot("room-three");
  await width(145);
  await shot("room-three-145");
  await width(200);
  await pick(alex);
  same((await indents()).slice(0, 8), [
    ...["All tracks 0", "Warm up 0", "Peak time 0", "Closers 0"],
    ...["After hours 0", "Rekordbox 0", "2026 8", "Set 1 16"],
  ]);
  await shot("friend");

  // A friend's exact name comes before the DJ's own that only contain it.
  await pick("xml");
  await e(
    `[...document.querySelectorAll("#sources-0 .sourceBranch")].slice(0,3).forEach(b=>b.click())`,
  );
  await delay(100);
  await e(`document.querySelector("#sources-0").scrollTop=130`);
  await delay(100);
  await type("after hours");
  same(await rows(), [
    "A | After hours | Alex",
    "M | After hours | Mira",
    "J | After hours | Jonas",
  ]);
  await type("peak time");
  await shot("search");
  same((await rows())[0], "Peak time | Mine");
  await type("set 1");
  same(
    (await rows(5)).map((r) => r.replace(/^RB \| /, "")),
    [
      ...["Set 1 | Rekordbox", "A | Set 1 | Alex", "M | Set 1 | Mira"],
      ...["J | Set 1 | Jonas", "Set 10 | Rekordbox"],
    ],
  );
  // Found by folder: the folder is named. The source in view comes first.
  await type("year 3 180");
  same((await rows(1))[0], "Set 180 | Rekordbox · Year 3");
  const { nodes } = await call("Accessibility.getFullAXTree");
  const names = nodes
    .filter((n) => n.role?.value === "button")
    .map((n) => n.name?.value);
  same(names.includes("Set 180 · Rekordbox · Year 3"), true);
  same(names.includes("Alex") && names.includes("Rekordbox"), true);
  // Opening one and clearing goes back to where the DJ was.
  await press("Enter");
  same(await chosen(), "rk-list-180");
  await press("Escape");
  same(
    [await at(), await e(`document.querySelector("#sources-0").scrollTop`)],
    ["xml", 130],
  );

  // Alex leaves while chosen: everything again, and one line says so.
  await pick(alex);
  await e(`crew.shift()`);
  await until(
    `document.querySelector("#sources-0 .sourceLeft")?.textContent==="Alex is no longer sharing"`,
  );
  same(await at(), "");
  await shot("friend-left");
  // Back again, the line is gone.
  await e(
    `crew.unshift({role:"dj-2",name:"Alex"});lend("dj-2",["All tracks"])`,
  );
  await until(
    `!!document.querySelector('#sources-0 [data-pick="${alex}"]')&&!document.querySelector("#sources-0 .sourceLeft")`,
  );
  await e("crew.shift()");
  await until(`!document.querySelector('#sources-0 [data-pick="${alex}"]')`);
  // Another DJ takes that place in the room. They come after the others.
  await e(
    `crew.unshift({role:"dj-2",name:"Bea"});lend("dj-2",["All tracks"],["Bea's own"])`,
  );
  await until(
    `!!document.querySelector('#sources-0 [data-pick="room-dj:dj-2:Bea"]')`,
  );
  same((await row()).slice(2, 5), [
    "room-dj:dj-3:Mira",
    jonas,
    "room-dj:dj-2:Bea",
  ]);
  same(await at(), "");
  await pick(jonas);
  same(await e(`!document.querySelector("#sources-0 .sourceLeft")`), true);
  // Nobody of this room is remembered for the next start.
  await delay(200);
  same(
    await e(`JSON.parse(localStorage["${store}"]).panes[0].playlistSource`),
    "",
  );
  // Under the pointer nothing moves until it leaves.
  const { x, y } = await e(
    `(()=>{const r=document.querySelector('#sources-0 [data-pick="xml"]').getBoundingClientRect();return{x:r.x+9,y:r.y+9}})()`,
  );
  const point = (x, y) =>
    call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  await point(x, y);
  await e(`crew.push({role:"dj-9",name:"Zoe"});lend("dj-9",["All tracks"])`);
  await until("lent.length===0");
  await delay(300);
  same((await row()).includes("room-dj:dj-9:Zoe"), false);
  await point(700, 700);
  await until(
    `!!document.querySelector('#sources-0 [data-pick="room-dj:dj-9:Zoe"],#sources-0 .moreSources')`,
  );

  // Eight people in a narrow list.
  await party(8);
  for (const px of [85, 110, 145, 200]) {
    await width(px);
    const seen = await row();
    for (const key of ["", "you", "xml"]) same(seen.includes(key), true);
    same(
      await e(
        `[...document.querySelectorAll("#sources-0 .sourceRow button")].every(b=>{const r=b.getBoundingClientRect(),n=document.querySelector("#sources-0").getBoundingClientRect();return r.right<=n.left+document.querySelector("#sources-0").clientWidth})`,
      ),
      true,
    );
    console.log(px + " px: " + seen.map((k) => k || "all").join(" "));
    await shot("room-eight-" + px);
  }
  await width(145);
  await click("#sources-0 .moreSources");
  await shot("room-eight-more");
  await click(`.sourceMenu [data-pick="${jonas}"]`);
  same([await at(), (await row()).includes(jonas)], [jonas, true]);
  await shot("room-eight-chosen");

  // An agent chooses by name, at the Play level.
  let asked = 0;
  const agent = async (route, input = {}) => {
    await e(
      `(()=>{window.agentSays=undefined;window.agentAsks=${JSON.stringify({ route, input: { level: "play", ...input } })};snap.agent_request=${++asked};snap.token++})()`,
    );
    await until("!!window.agentSays");
    const said = await e("window.agentSays");
    if (said.error) throw Error(said.error);
    await delay(150);
    return said.result;
  };
  await agent("act", {
    selector: "library.1.source.rekordbox",
    action: "click",
  });
  same(await at(), "xml");
  await agent("act", { selector: "library.1.source.more", action: "click" });
  await agent("act", { selector: "library.1.source.dj-9", action: "click" });
  same(await at(), "room-dj:dj-9:Noor");

  // A real picture once the People panel has fetched it.
  await e(`localStorage.setItem("selecta.vrdex.pictures.v1","true")`);
  await party(3);
  await width(200);
  same(await e(`!document.querySelector(".sourceRow img")`), true);
  await click("[data-id=room]");
  await until(`!!document.querySelector("#sources-0 .sourceRow img")`);
  await press("Escape");
  await shot("room-pictures");

  same(
    edge.logs.filter((l) => /exception|Error:/.test(l)),
    [],
  );
  console.log(checks + " checks passed. Pictures: " + shots);
} finally {
  edge?.close();
  server.close();
  server.closeAllConnections();
  await delay(500);
  try {
    rmSync(temp, { recursive: true, force: true });
  } catch {
    /* Edge still holds its profile. */
  }
}
