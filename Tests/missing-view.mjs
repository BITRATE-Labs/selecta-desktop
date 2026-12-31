// Tracks whose file is missing: left out of every list and search, counted at
// the end, and safe in a playlist where a row is dragged past one. Headless
// Edge, fake backend. Run `npx vite build` first.
// Usage: node Tests/missing-view.mjs [png folder]
import console from "node:console";
import process from "node:process";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { viewFixture, installDesk, waitForDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";
const suite = viewFixture("missing", process.argv[2]);
const server = await suite.serve();
let edge;
// The mock's Rekordbox library has 16,000 tracks and 20 without a file. Here
// it gets 1,000 more of those, and the DJ's playlist one after its 3rd row.
const source = `${mock}
{const {invoke}=window.__TAURI_INTERNALS__;window.asked=[];
 window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
  if(a?.req?.cmd==="playlist")asked.push(a.req);
  const r=await invoke(cmd,a);
  if(a?.req?.cmd!=="library")return r;
  const {catalog}=structuredClone(r),{items}=catalog.linked;
  for(let i=0;i<1000;i++)items["lost-"+i]={fields:{Name:"Lost "+i},issue:"File not found",cues:[],tempos:[],markers:[]};
  catalog.playlists[0].ids.splice(3,0,"unavailable-0");
  catalog.playlists[1].ids=["unavailable-1"];
  catalog.beatport.unavailable=r.songs.slice(...window.gone??[0,0]).map(s=>s.id);
  return {...r,catalog,generation:snap.generation};}}`;
try {
  edge = await suite.open();
  const { call, evaluate: e, shot } = edge.page;
  await installDesk(call, source);
  const until = waitForDesk(edge);
  const open = async () => {
    await call("Page.navigate", {
      url: `http://127.0.0.1:${server.address().port}/index.html?empty&linked`,
    });
    await until(`document.querySelectorAll("[data-track]").length>3`);
    await delay(400);
  };
  const click = async (selector) => {
    await e(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await delay(200);
  };
  const type = async (selector, text) => {
    await e(
      `(()=>{const i=document.querySelector(${JSON.stringify(selector)});i.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(i,${JSON.stringify(text)});i.dispatchEvent(new Event("input",{bubbles:true}))})()`,
    );
    await delay(250);
  };
  const pane = '[data-pane="0"] ';
  const look = (n = 0) =>
    e(`(()=>{const p=document.querySelector('[data-pane="${n}"]');return {
      count:p.querySelector(".rowCount").textContent,
      line:p.querySelector(".missingTracks")?.innerText.replace(/\\s+/g," ").trim()??null,
      lit:p.querySelector(".filtersButton").classList.contains("chosen"),
      none:p.querySelector(".songs").innerText.includes("No tracks")}})()`);
  const numbers = () =>
    e(
      `[...document.querySelectorAll('${pane}.song')].slice(0,6).map(r=>+r.dataset.position)`,
    );
  const end = () =>
    e(
      `(()=>{const s=document.querySelector('${pane}.songs');s.scrollTop=s.scrollHeight})()`,
    );
  const show = pane + ".missingTracks button";
  // The first whole row in view and the selected one, by title.
  const view = () =>
    e(`(()=>{const s=document.querySelector('${pane}.songs'),y=s.querySelector(".songHead").getBoundingClientRect().bottom-1;
      const title=r=>r?.querySelector(".title").innerText.trim();
      return {first:title([...s.querySelectorAll(".song")].find(r=>r.getBoundingClientRect().top>=y)),
        selected:title(s.querySelector(".song.selected")),atEnd:s.scrollTop+s.clientHeight>=s.scrollHeight-1}})()`);
  // The drive with these tracks goes or comes back.
  const drive = async (gone, count) => {
    await e(
      `window.gone=${gone};snap.generation++;window.dispatchEvent(new Event("desk-changed"))`,
    );
    await until(
      `document.querySelector('${pane}.rowCount').textContent==="${count}"&&!document.querySelector('[data-pane="0"][aria-busy=true]')`,
    );
    await delay(200);
  };

  // The end of a long list. One choice for both panes.
  await open();
  await click('[data-pane="1"] [data-source="all"]');
  const hidden = { count: "16000", lit: false, none: false };
  const line = "1,020 missing tracks ";
  assert.deepEqual(await look(), { ...hidden, line: line + "Show" });
  await end();
  await delay(300);
  await shot("missing-end");
  const spent = await e(`new Promise(done=>{const t=performance.now();
    document.querySelector('${show}').click();
    requestAnimationFrame(()=>setTimeout(()=>done(performance.now()-t)))})`);
  console.log("Shown among 17,020 rows in " + Math.round(spent) + " ms");
  assert(spent < 400, "slow: " + spent);
  for (const n of [0, 1])
    assert.deepEqual(await look(n), {
      count: "17020",
      line: line + "Hide",
      lit: true,
      none: false,
    });
  // The end of the list, and so Hide, is still under the mouse.
  assert((await view()).atEnd);
  await shot("missing-shown");

  // Remembered, and cleared with the other filters.
  await open();
  assert.equal((await look()).count, "17020");
  await e(`document.querySelector('${pane}.songs').scrollTop=100000`);
  await delay(200);
  await click("[data-id=clear-filters-0]");
  assert.equal(await e(`document.querySelector('${pane}.songs').scrollTop`), 0);
  assert.deepEqual(await look(), { ...hidden, line: line + "Show" });
  assert.equal((await look(1)).count, "16000");
  await click("[data-id=filters-0]");
  const box = `[...document.querySelectorAll(".filterCard:popover-open label")].find(l=>l.innerText.trim()==="Missing tracks").querySelector("input")`;
  assert.equal(await e(box + ".checked"), false);
  await shot("missing-filters");
  await e(box + ".click()");
  await delay(200);
  assert.equal((await look()).count, "17020");
  await e(box + ".click()");
  await click("[data-id=applyFilters]");

  // A drive goes while the list is open. The list stays where it was, and the
  // selection passes to the row after a lost one.
  const list = `document.querySelector('${pane}.songs')`;
  await e(list + ".scrollTop=100000");
  await delay(200);
  await e(
    `[...document.querySelectorAll('${pane}.song')].find(r=>r.innerText.includes("Track 04549")).click()`,
  );
  await delay(200);
  await drive("[4000,6000]", 14000);
  assert.equal((await view()).selected, "Track 06000");
  await drive("[0,0]", 16000);
  await e(list + ".scrollTop=200000");
  await delay(200);
  const { first } = await view();
  await drive("[0,2000]", 14000);
  assert.equal((await view()).first, first);
  await drive("[0,0]", 16000);
  assert.equal((await view()).first, first);

  // Counts only what the search would add, and stands in for an empty list.
  await type(pane + ".search input", "lost 99");
  assert.deepEqual(await look(), {
    count: "0",
    line: "19 missing tracks Show",
    lit: false,
    none: false,
  });
  await shot("missing-empty");
  await click(show);
  assert.equal((await look()).count, "19");
  await click(show);
  await type(pane + ".search input", "track 00001");
  assert.equal((await look()).line, null);
  await type(pane + ".search input", "nothing like it");
  assert.deepEqual(await look(), { ...hidden, count: "0", line: null });
  assert.equal(
    await e(`document.querySelector('${pane}.songs .emptyState b').innerText`),
    "No matches",
  );
  assert.equal(
    await e(`document.querySelector('${pane}.resetResults > span').innerText`),
    "16,000 hidden",
  );
  await type(pane + ".search input", "");

  // The tree's own entry still lists them, with nothing to add.
  await click(pane + '[data-pick="xml"]');
  await until(`!!document.querySelector('${pane}[data-source="missing"]')`);
  await click(pane + '[data-source="missing"]');
  assert.deepEqual(await look(), { ...hidden, count: "1020", line: null });

  // A playlist keeps its numbers. The first row goes past the hidden 4th.
  await click(pane + '[data-pick="you"]');
  await until(`!!document.querySelector('${pane}[data-source="mine-1"]')`);
  await click(pane + '[data-source="mine-1"]');
  assert.deepEqual(await numbers(), [1, 2, 3, 5, 6, 7]);
  assert.equal((await look()).line, "1 missing track Show");
  await shot("missing-playlist");
  await e(`(()=>{const rows=document.querySelectorAll('${pane}.song'),list=document.querySelector('${pane}.songs');
    const dataTransfer=new DataTransfer(),r=rows[3].getBoundingClientRect();
    const fire=(el,type,at)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer,clientX:r.left+50,clientY:at}));
    fire(rows[0],"dragstart",0);fire(rows[3],"dragover",r.top+3);fire(rows[3],"drop",r.top+3);})()`);
  await until("asked.length>0");
  const ids = await e(
    `[...document.querySelectorAll('${pane}.song')].slice(0,4).map(r=>r.dataset.track)`,
  );
  const { action, from, id, anchor } = await e("asked[0]");
  assert.deepEqual(
    { action, from, id, anchor },
    {
      action: "place",
      from: 0,
      id: ids[0],
      anchor: { index: 4, id: ids[3], after: false },
    },
  );
  await click(show);
  assert.deepEqual(await numbers(), [1, 2, 3, 4, 5, 6]);
  await click(show);
  await click(pane + '[data-source="mine-2"]');
  assert.deepEqual(await look(), {
    ...hidden,
    count: "0",
    line: "1 missing track Show",
  });
  await shot("missing-only");

  // Ctrl+K, with the same choice.
  await e(
    `window.dispatchEvent(new KeyboardEvent("keydown",{key:"k",code:"KeyK",ctrlKey:true,bubbles:true}))`,
  );
  await until(`!!document.querySelector("[data-id=quick-find]")`);
  await type("[data-id=quick-find]", "lost 99");
  const found = () =>
    e(
      `document.querySelector("#quick-results").innerText.replace(/\\s+/g," ").trim()`,
    );
  assert.equal(await found(), "19 missing tracks Show");
  await shot("missing-search");
  await click("[data-id=missing-search]");
  assert.match(await found(), /^Lost 99 .* 19 missing tracks Hide$/);
  await click("[data-id=quick-filter-playlists]");
  assert.equal(await found(), "No matching playlists");
  assert.equal(await e("asked.length"), 1);
  assert.deepEqual(edge.logs, []);
  console.log("Missing tracks: counts, playlist gaps, drag, empty and search");
} finally {
  await suite.removeWithRetries(edge, server);
}
