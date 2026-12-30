// The grid controls at the waveform and Selecta's suggested grid in the
// Edit track window, in headless Edge.
// Run `npx vite build` first. Usage: node Tests/editor-grid-view.mjs
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  buttonInsets,
  viewFixture,
  installDesk,
  viewport,
  waitForPaint,
} from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("editor-grid", process.argv[2]);
const server = await suite.serve();
const HZ = 48000;
const beat = (HZ * 60) / 174;
// Selecta measured 175 BPM. The track's own grid says 174, from `from`.
const source =
  mock +
  `if(ask.get("from")==="none")snap.view.board.decks[0].has_grid=false;
  if(ask.has("automatic"))Object.assign(snap.view.board.decks[0],{starts:0,pos:0});
  if(ask.has("room")){joinRoom();snap.room.group.decks[0]={id:id(0),title:titles[0],artist:"",key:"4A",frames:48000*300,cue:0,drop:0,cue_source:"dj-1",focus:0,waiting:false,incomplete:false,failed:false,waiting_on:[],prepared:1,pages:1,available:[],sources:[]};}
  {const real=__TAURI_INTERNALS__.invoke;__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  if(cmd==="request"&&ask.has("sources")&&a.req.cmd==="beatport"){
    if(a.req.op==="status")return {account:{signed:true},task:{},sync:{}};
    if(a.req.op==="search"){
      window.searched=a.req;
      return {rows:[
        {id:"80001",artist:"Artist 0",title:"Revised title (VIP)",seconds:213},
        {id:"80002",artist:"Artist 0",title:"Revised title (Original Mix)",seconds:213}
      ]};
    }
    throw Error("Unexpected Beatport operation");
  }
  if(cmd==="waveform")return new Uint8Array(6000).fill(90).buffer;
  if(cmd==="request"&&a.req.cmd==="analysis"&&a.req.library)
    return {deck:{...deck(0),id:a.req.id,rev:0,pos:0},analysis:null,phrases:[],onGrid:true};
  if(cmd==="request"&&a.req.cmd==="analysis"&&ask.has("automatic")&&a.req.side===0)
    return {analysis:{bpm:175,grid:3000,recommended:true,phrases:[]},phrases:[],onGrid:true,
      linked_cues:{original:{"rb-cue-1":[0,null]},current:{"rb-cue-1":[0,null]},suggested:{"rb-cue-1":[3000,null]}}};
  const r=await real(cmd,a);
  if(cmd==="request"&&a.req.cmd==="edit"){
    window.saved=a.req;
    if(a.req.automatic) {
      window.autoCount=(window.autoCount||0)+1;
      snap.view.board.decks[0].marks=a.req.marks;
    }
  }
  if(cmd==="request"&&a.req.cmd==="library"){
   const s=r.songs[0],from=ask.get("from");
   if(ask.has("copies")){
     r.recording_matches=[[s.id,r.songs[1].id]];
     r.songs[1].marks={...r.songs[1].marks,bpm:112};
     r.catalog.linked.items[r.songs[1].id]={fields:{},tempos:[],markers:[],cues:[{key:"cue",at:0,slot:0,name:"",kind:"cue"}]};
   }
   s.analysis={bpm:175,grid:3000,recommended:false,phrases:s.phrases};
   if(ask.has("anchors")){
     r.catalog.linked.items[s.id]={fields:{},tempos:[],markers:[],cues:[{key:"rb-cue-1",at:0,slot:0,name:"",kind:"cue"}],
       cue_grid:{bpm:174,first:0,pins:{"rb-cue-1":[{original:0,beat:0},null]}}};
     s.linked_cues={original:{"rb-cue-1":[0,null]},current:{"rb-cue-1":[0,null]},suggested:{"rb-cue-1":[3000,null]}};
   }
   if(from==="none")s.onGrid=s.tagged=false;
   else if(from==="manual")s.mine={manual:true,pinned:["grid","bpm"]};
   else s.meta={SelectaGridSource:from};
   if(ask.has("sources"))r.songs.find(t=>t.title==="Night Drive 0").meta={Grouping:"Dubplate",TotalTime:"213"};
   if(ask.has("same"))s.analysis.bpm=174,s.analysis.grid=0;
   if(ask.has("restore")){
     r.catalog.local[s.id]={manual:true,cues:[],hidden:[],pinned:["grid"],selecta_grid:true,source_grid:{bpm:172,grid:1200.375,has_grid:true}};
     s.analysis.bpm=174;s.analysis.grid=0;
   }
  }
  return r;}}`;
let edge;
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  const until = waitForPaint(e, 150, 150);
  const $ = (q) => `document.querySelector(${JSON.stringify(q)})`;
  const click = async (q) => {
    await e(`${$(q)}.click()`);
    await delay(120);
  };
  const type = async (q, value) => {
    await e(
      `{const n=${$(q)};Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(n,${JSON.stringify(value)});n.dispatchEvent(new Event("input",{bubbles:true}))}`,
    );
    await delay(120);
  };
  const edit = async () => {
    await until(`!!document.querySelector('[data-id="edit0"]:enabled')`);
    await click('[data-id="edit0"]');
    await until(`!!${$(".editorDetail canvas")}`);
  };
  const { port } = server.address();
  const open = async (query) => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${port}/index.html?library=1&${query}`,
    });
    if (query === "from=rekordbox") {
      await until(`!!${$('[data-id="edit0"][data-review]')}`);
      assert.equal(
        await e(`!!${$(".gridNotice,.gridReviewWaves")} || !!window.saved`),
        false,
      );
      assert.ok(
        await e(
          `[...document.querySelectorAll(".deckWaves .wave")].some(w=>getComputedStyle(w).filter==="none" && getComputedStyle(w).pointerEvents!=="none")`,
        ),
      );
    }
    await edit();
  };
  const at = () =>
    e(`+${$('[data-id="editor-wave"]')}.getAttribute("aria-valuenow")`);
  const key = async (name, code, modifiers = 0) => {
    for (const kind of ["keyDown", "keyUp"])
      await call("Input.dispatchKeyEvent", {
        type: kind,
        key: name,
        code: name,
        windowsVirtualKeyCode: code,
        modifiers,
        ...(name === "Enter" && kind === "keyDown" && { text: "\r" }),
      });
    await delay(120);
  };
  const press = async (x, y, modifiers = 0) => {
    for (const kind of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        type: kind,
        x,
        y,
        button: "left",
        clickCount: 1,
        modifiers,
      });
    await delay(150);
  };
  const box = (q) =>
    e(
      `(()=>{const r=${$(q)}.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height}})()`,
    );
  // Everything the DJ can change here, as shown.
  const state = () =>
    e(
      `JSON.stringify([...document.querySelectorAll(".editorRail input,.editorMeta input,.editorPrecision input,.gridShift,.gridMarkerChoice [aria-pressed=true]")].map(n=>n.value||n.textContent))`,
    );
  const grid = async () => +(await e(`${$('input[name="grid"]')}.value`));
  const edited = () => e(`!${$(".editorActions .grow + button")}.disabled`);
  const choices = () =>
    e(
      `[...document.querySelectorAll(".gridDraft button")].map(b=>b.textContent).join()`,
    );

  await installDesk(call, source);

  await call("Page.navigate", {
    url: `http://127.0.0.1:${port}/index.html?library=1&from=rekordbox&anchors&automatic`,
  });
  await until("!!window.saved");
  await delay(450);
  assert.deepEqual(
    await e(
      "[autoCount,saved.automatic,saved.alignLinked,saved.marks.cue,saved.marks.bpm,!!document.querySelector('.gridNotice')]",
    ),
    [1, true, true, 3000, 175, false],
  );
  await open("from=rekordbox&restore");
  await click('[data-id="preview-source-grid"]');
  await click('[data-id="saveEdit"]');
  await until("!!window.saved");
  assert.deepEqual(
    await e("[saved.restoreGrid,saved.marks.grid,saved.marks.bpm]"),
    [true, 1200.375, 172],
  );

  // Typed note names and wheel settings refer to the same key, also
  // when editing the downbeat and saving both changes together.
  await open("from=manual&same");
  await type('.editorMeta input[name="key"]', "Am");
  await type('input[name="grid"]', "0.02");
  await click('[data-id="saveEdit"]');
  await until("!!window.saved");
  assert.equal(await e("saved.marks.grid"), 960);
  await edit();
  assert.equal(
    await e(`${$('.editorMeta input[name="key"]')}.value`),
    "8A",
    "the A minor edit survived saving the grid",
  );
  await type('.editorMeta input[name="key"]', "13A");
  assert.ok(await e(`${$('[data-id="saveEdit"]')}.disabled`));
  assert.equal(
    await e(
      `${$('.editorMeta input[name="key"]')}.getAttribute("aria-invalid")`,
    ),
    "true",
  );
  await type('.editorMeta input[name="key"]', "1m");
  assert.ok(!(await e(`${$('[data-id="saveEdit"]')}.disabled`)));
  await click('[data-id="editor-info"]');
  assert.equal(await e(`${$('select[name="key"]')}.value`), "8A");
  await e('localStorage.removeItem("selecta-track-tags-v1")');

  // Library and deck actions open one editor. A file edit has no live side.
  await call("Page.navigate", {
    url: `http://127.0.0.1:${port}/index.html?library=1&from=rekordbox&sources`,
  });
  const row = `[...document.querySelectorAll(".trackCell")].find(n=>n.textContent.includes("Night Drive 0"))`;
  await until(`!!${row}`);
  await e(
    `${row}.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true,clientX:300,clientY:400}))`,
  );
  const info = `[...document.querySelectorAll("button")].find(b=>b.textContent.includes("Edit track"))`;
  await until(`!!${info}`);
  await e(`${info}.click()`);
  await until(`!!${$(".tagReview")}`);
  assert.ok(
    await e(`!!${$('[data-id="editor-info"][aria-pressed="true"]')}`),
    "library editor has the track info tab",
  );
  await type('input[name="title"]', "Revised title");
  await click(".trackSources summary");
  await until(`!!${$('.trackSources [aria-label="Tag as Dubplate"]')}`);
  assert.match(await e(`${$(".trackSources")}.textContent`), /Revised title/);
  const linkAction = async (text) => {
    const link = `[...document.querySelectorAll(".listingReview button")].find(b=>b.textContent.trim()===${JSON.stringify(text)})`;
    await until(`!!${link}`);
    await e(`${link}.click()`);
  };
  assert.equal(await e("!!window.searched"), false);
  await linkAction("Find matches");
  await until(
    '!!window.searched && document.querySelector(".listingReview").textContent.includes("#80002")',
  );
  assert.equal(await e("searched.q"), "Artist 0 Revised title");
  assert.doesNotMatch(await e(`${$(".listingReview")}.textContent`), /80001/);
  await shot("source-hints");
  await linkAction("Use link");
  await until(
    'document.querySelector(".listingReview").textContent.includes("Remove link")',
  );
  const storedLinks = 'localStorage.getItem("selecta-beatport-listings-v1")';
  assert.equal(await e(storedLinks), null);
  await click('.trackSources [aria-label="Tag as Dubplate"]');
  await until(
    `!!${$('.personalTags [aria-label="Dubplate"][aria-checked="true"]')}`,
  );
  await click(".personalTags .tagBottom button.bare");
  await until(`!${$(".personalTags")}`);
  assert.equal(await e(`${$('input[name="title"]')}.value`), "Revised title");
  assert.ok(await e('!sent.some(req=>req.cmd==="track_tags")'));
  await click('[data-id="editor-grid"]');
  await type('input[name="bpm"]', "169");
  await click('[data-id="editor-info"]');
  assert.equal(await e(`${$('input[name="title"]')}.value`), "Revised title");
  await click(".tagReview button.primary");
  await until("!!window.saved");
  assert.deepEqual(
    await e(
      "[saved.library, 'side' in saved, saved.marks.bpm, saved.from.bpm]",
    ),
    [true, false, 169, 174],
  );
  await until(
    `[...document.querySelectorAll(".trackCell")].some(n=>n.textContent.includes("Revised title"))`,
  );
  assert.deepEqual(await e(`JSON.parse(${storedLinks})`), [
    ["10".padStart(64, "0"), "80002"],
  ]);
  await edit();
  await click('[data-id="editor-info"]');
  assert.ok(await e(`!!${$('.tagReview input[name="title"]')}`));

  await open("from=rekordbox&anchors");
  assert.match(
    await e(`${$(".gridSource")}.textContent`),
    /Rekordbox.*174 BPM.*Selecta estimate.*175 BPM/,
  );
  await click('[data-id="grid-preview"]');
  assert.equal(
    await e(`${$('[data-id="align-linked"]')}.getAttribute("aria-pressed")`),
    "true",
  );
  await click('[aria-label="Rekordbox cue timing"] button:first-of-type');
  assert.equal(
    await e(`${$('[data-id="align-linked"]')}.getAttribute("aria-pressed")`),
    "false",
  );
  await click('[data-id="align-linked"]');
  await click('[data-id="saveEdit"]');
  await until("!!window.saved");
  assert.deepEqual(
    await e("[saved.alignLinked,saved.selectaGrid,saved.marks.cue]"),
    [true, true, 3000],
  );

  await open("from=rekordbox&anchors");
  await type('input[name="grid"]', "0.172");
  await until(`!!${$('[data-id="cue-offset"]')}`);
  await shot("edited-downbeat");
  assert.match(
    await e(`${$('[data-id="cue-offset"]')}.textContent`),
    /half a beat/,
  );
  assert.equal(
    await e(`${$('[data-id="align-linked"]')}.getAttribute("aria-pressed")`),
    "false",
  );
  await click('[data-id="align-linked"]');
  await click('[data-id="saveEdit"]');
  await until("!!window.saved");
  assert.deepEqual(
    await e("[saved.alignLinked,!!saved.selectaGrid,saved.marks.cue]"),
    [true, false, 8256],
  );

  for (const move of [true, false]) {
    await open("from=rekordbox&anchors");
    // The fixture starts on a beat. Advance the editor cursor by 1 ms.
    await e(`${$('[data-id="editor-wave"]')}.focus()`);
    await key("ArrowRight", 39, 2);
    await click('[data-id="pin-grid"]');
    assert.equal(await grid(), 40.001);
    await until(`!!${$('[data-id="align-linked"]')}`);
    const downbeat = await grid();
    const dialog = 'dialog[open][aria-label="Align Rekordbox cues?"]';
    await click('[data-id="saveEdit"]');
    await until(`!!${$(dialog)}`);
    assert.equal(await e("!!window.saved"), false);
    await shot("review-cues");
    await click('[data-id="cue-back"]');
    assert.equal(await grid(), downbeat);
    assert.equal(await e("!!window.saved"), false);
    await click('[data-id="saveEdit"]');
    await click(move ? '[data-id="cue-align-save"]' : '[data-id="cue-keep"]');
    await until("!!window.saved");
    assert.deepEqual(await e("[!!saved.alignLinked,saved.marks.cue]"), [
      move,
      move
        ? Math.round(HZ * downbeat - Math.round((HZ * downbeat) / beat) * beat)
        : 0,
    ]);
  }

  await open("from=rekordbox&copies");
  await click('[data-id="editor-info"]');
  await click(".compareCopies summary");
  assert.equal(
    await e('document.querySelectorAll(".compareCopies li").length'),
    2,
  );
  assert.match(await e(`${$(".compareCopies")}.textContent`), /112 BPM1 cue/);

  // Both choices stay for every source, through every edit and a preview.
  for (const [query, no] of [
    ["from=rekordbox", "Keep grid"],
    ["from=manual", "Keep grid"],
    ["from=selecta", "Keep grid"],
    ["from=none", "Keep BPM"],
    ["from=rekordbox&room", "Keep grid"],
  ]) {
    await open(query);
    assert.equal(
      await e(`["title","artist","key","grid","cue"].every(name=>{
      const el=document.querySelector('input[name="'+name+'"]');
      return el?.offsetWidth && el.form?.id==="editor-form" && el.getBoundingClientRect().right<=innerWidth;
    })`),
      true,
      "Track details and exact times are visible when the editor opens",
    );
    if (query === "from=rekordbox") await shot("direct-fields");
    const both = no + ",Preview grid & markers";
    assert.equal(await choices(), both, query);
    for (const [name, run] of [
      ["tempo", () => type('input[name="bpm"]', "173")],
      ["half", () => click('[aria-label="Halve BPM"]')],
      ["double", () => click('[aria-label="Double BPM"]')],
      ["nudge", () => click('[data-id="grid-later"]')],
      ["downbeat", () => click('[data-id="pin-grid"]')],
      ["start cue", () => click('[data-id="pin-cue"]')],
      ["reset", () => click(".editorActions .grow + button")],
    ]) {
      await run();
      assert.equal(await choices(), both, query + " " + name);
    }
    assert.equal(await edited(), false, query + " reset");

    // A preview goes away without a trace, also over the DJ's own edits.
    const clean = await state();
    await click('[data-id="grid-preview"]');
    assert.equal(await choices(), no + ",Undo preview");
    await click('[data-id="grid-later"]');
    await click('[data-id="pin-grid"]');
    assert.equal(await choices(), no + ",Undo preview", "edits in a preview");
    await click('[data-id="grid-preview"]');
    assert.equal(await state(), clean, query + " undo preview");
    assert.equal(await edited(), false, query + " counts as edited");
    assert.ok(
      await e(
        `!!${$(".editorControls")} && !!${$(".markerBar")} && !${$(".cueTabs")}`,
      ),
    );
    await click('[data-id="phrase-markers"]');
    assert.equal(await choices(), both, query + " while filtering markers");
    await click('[data-id="points0"]');

    await click('[data-id="grid-later"]');
    await click('[data-id="grid-later"]');
    const mine = await state();
    await click('[data-id="phrase-markers"]');
    assert.match(await e(`${$(".markerBar")}.innerText`), /Save or reset/);
    await click('[data-id="points0"]');
    assert.equal(await state(), mine, "filtering never submits a grid draft");
    assert.equal(await e("!!window.saved"), false);
    assert.match(mine, /10 ms/);
    // A preview starts with the markers where they are, and leaves the DJ's
    // own choice alone.
    const snap = ".gridMarkerChoice button:last-of-type";
    await click(snap);
    const snapped = await state();
    assert.match(snapped, /Snap to new grid/);
    await click('[data-id="grid-preview"]');
    assert.doesNotMatch(await state(), /Snap to new grid/);
    await click(snap);
    await click('[data-id="grid-preview"]');
    assert.equal(await state(), snapped, query + " snapped markers");
    await click(".gridMarkerChoice button");
    await click('[data-id="grid-preview"]');

    // No keeps the edits and the editor, and it counts for good.
    await click('[data-id="grid-keep"]');
    assert.equal(await state(), mine, query + " keep");
    assert.equal(await choices(), "", query + " refused");
    await click('[data-id="saveEdit"]');
    assert.equal(await e(`Math.round(saved.marks.grid)`), 480);
    await until(`!${$(".editorWave")}`);
    await edit();
    assert.equal(await choices(), "", query + " refused for good");
    await e(`localStorage.removeItem("selecta.gridReviews.v1")`);
  }

  // Nothing to suggest where both grids agree.
  await open("from=rekordbox&same");
  assert.equal(await choices(), "");

  // One button right under the waveform: the beat near a click, or the exact
  // place away from one.
  await open("from=rekordbox");
  const wave = await box('[data-id="editor-wave"]');
  const button = await box('[data-id="pin-grid"]');
  assert.ok(button.y - wave.y - wave.h < 20, "far from the waveform");
  while (+(await e(`${$(".editorRail .zoomCount")}.textContent`)) > 4)
    await click('.editorRail [aria-label="Zoom in"]');
  const y = wave.y + wave.h * 0.55;
  const line = wave.x + wave.w / 2 + wave.w / 4; // one beat on
  const first = Math.round(Math.round((HZ * 40) / beat) * beat);
  const beside = line + ((first - HZ * 40) / beat) * (wave.w / 4) + 6;
  // Alt, as the key cap says, is exact beside a beat too.
  assert.equal(await e(`${$(".editorActions kbd")}.textContent`), "Alt");
  await press(beside, y, 1);
  const alt = await at();
  await press(beside, y);
  const near = await at();
  assert.ok(alt - near > 100, "Alt is exact");
  assert.equal(near, Math.round((Math.round(first / beat) + 1) * beat));
  await click('[data-id="pin-grid"]');
  assert.equal(Math.round((await grid()) * HZ), near, "a beat");
  await press(line + wave.w / 8, y);
  const free = await at();
  const off = (free - near) / beat;
  assert.ok(Math.abs(off - Math.round(off)) > 0.05, "between beats");
  await click('[data-id="pin-grid"]');
  assert.equal(Math.round((await grid()) * HZ), free, "the exact place");

  // The same by keyboard, then 1 ms finer and back.
  await e(`${$('[data-id="editor-wave"]')}.focus()`);
  await key("ArrowRight", 39);
  for (let n = 0; n < 9; n++) {
    await key("Tab", 9);
    if (await e(`document.activeElement.dataset.id==="pin-grid"`)) break;
  }
  await key("Enter", 13);
  assert.equal(Math.round((await grid()) * HZ), await at(), "keyboard");
  // Enter in the tempo saves.
  await e(`delete window.saved;${$('input[name="bpm"]')}.focus()`);
  await key("Enter", 13);
  await until("!!window.saved");

  // Nothing is cut off, in a small window and with large text.
  for (const [width, height, text] of [
    [760, 400, 225],
    [900, 700, 100],
    [900, 700, 150],
    [900, 700, 200],
    [1440, 900, 200],
    [3840, 2160, 100],
  ]) {
    await viewport(call, width, height);
    await open("from=rekordbox&flx&text=" + text);
    const insets = await e(buttonInsets('[data-id="store-cue"]'));
    assert.ok(
      Math.min(...insets) >= 7,
      "the marker action keeps its padding at " + width + " / " + text,
    );
    const header = await e(`(()=>{
      const info=${$('[data-id="editor-info"]')};
      const close=info.closest("dialog").querySelector(".modalDismiss");
      const corner=close.getBoundingClientRect();
      const wave=${$(".editorDetail canvas")}.getBoundingClientRect();
      return {
        gap:corner.left-info.getBoundingClientRect().right,
        visible:document.elementFromPoint(wave.x+5,wave.y+5)?.closest(".editorDetail")!=null,
      };
    })()`);
    assert.ok(header.gap >= 8, "Track info stays clear of Close");
    assert.ok(header.visible, "The header leaves room for the waveform");
    assert.equal(
      await e(
        `(()=>{const d=${$("dialog")},r=${$(".editorRail")},b=r.getBoundingClientRect();return d.scrollWidth<=d.clientWidth&&[...r.querySelectorAll("button,input,span,time,small")].every(n=>{const c=n.getBoundingClientRect();return c.left>=b.left&&c.right<=b.right&&c.bottom<=b.bottom&&n.scrollWidth<=n.clientWidth+2})})()`,
      ),
      true,
      `${width} at ${text}%`,
    );
    await click('[data-id="editor-info"]');
    assert.ok(
      await e(`${$("dialog")}.scrollWidth <= ${$("dialog")}.clientWidth`),
      `track info at ${width} / ${text}%`,
    );
  }
  assert.deepEqual(
    edge.logs.filter((l) => /Uncaught|Maximum update/.test(l)),
    [],
  );
  console.log("Grid controls and suggestion passed");
} finally {
  await suite.disconnectAndDiscard(edge, server);
}
