// Match two different tracks while auditioning a third. No transport action
// or change to global Master should be needed to use either pane.
import assert from "node:assert/strict";
import console from "node:console";
import { controls } from "../web/cdp.mjs";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, until, e, dispose, size, shot, key, call, edge } =
  await openDesk("recommended");
const { click } = controls(edge.page);
const fixture =
  mock +
  `
const board=snap.view.board;
for (const [i,s] of songs.entries()) {
 const high=i===0 || i===4;
 s.key=high?"4A":"10A";
 s.marks={...s.marks,bpm:high?174:124};
 s.artist="Performer "+i;
 if(i<4) board.decks[i].marks=s.marks;
}
window.start=(side)=>{
 board.tempo_master=side;
 board.decks.forEach((d,i)=>d.playing=i===side);snap.token++;
};
window.swap=()=>{
 board.decks[0]={...board.decks[1],id:songs[5].id,rev:4,playing:false};snap.token++;
};
window.first=i=>document.querySelector('[data-pane="'+i+'"] .song[data-position="1"]')?.dataset.track;
window.which=i=>document.querySelector('[data-pane="'+i+'"] .recommendFor button[aria-pressed=true]')?.innerText;
window.result=i=>first(i)===songs[4].id;
window.eligible=i=>[...document.querySelectorAll('[data-pane="'+i+'"] .song[data-track]')].every(r=>!board.decks.some(d=>d.length&&d.id===r.dataset.track));
window.fits=()=>[...document.querySelectorAll('.discoveryBar')].every(r=>r.scrollWidth<=r.clientWidth+1);
if (ask.has("discover")) {
 songs.forEach((s,i)=>s.path=(i===8?"Music/Singles/":"Music/Albums/")+i+".wav");
 catalog.linked.lists.at(-1).ids=[songs[6].id];
 for(let i=0;i<400;i++)catalog.playlists.push({key:"list-"+i,name:"Collection "+i,folder:[],ids:[songs[7].id]});
}
window.bar=i=>document.querySelector('[data-pane="'+i+'"] .discoveryBar');
window.compact=i=>{
 const b=bar(i);
 const buttons=[...b.querySelectorAll('button,.moreTargets')];
 return buttons.every(el=>el.offsetWidth>0 && Math.abs(el.getBoundingClientRect().top-buttons[0].getBoundingClientRect().top)<1);
};
window.source=i=>bar(i).querySelector('[aria-label="Recommendation source"]');
window.options=()=>[...document.querySelectorAll(':popover-open [role=option]')];
window.active=()=>document.getElementById(document.activeElement.getAttribute("aria-activedescendant"));
if(ask.has("more"))board.decks[5]={...board.decks[0],id:songs[3].id};
else board.decks[3].length=0;
start(0);
`;
const hit = async (s) => {
  const node = "document.querySelector(" + JSON.stringify(s) + ")";
  await until("!!" + node);
  await e(node + ".click()");
};
const show = (i) => hit('[data-pane="' + i + '"] [data-source=recommended]');
const pin = (i, button) =>
  hit(
    '[data-pane="' +
      i +
      '"] .recommendFor button:nth-child(' +
      (button + 1) +
      ")",
  );
async function checkSourcePicker() {
  await navigate("library=20&decks=8&more&discover");
  await hit("[data-id=panes-splitX]");
  for (const i of [0, 1]) await show(i);
  await until("bar(0)?.querySelector('.moreTargets') && !!source(1)");
  await pin(0, 1);
  await e("swap()");
  await until("!!bar(0).querySelector('.heldTarget')");
  for (const width of [650, 520, 438, 320]) {
    await size(width * 2 + 4, 900);
    await until("bar(0).clientWidth===" + width);
    assert.ok(await e("fits() && compact(0) && compact(1)"), "Pane " + width);
    if (width >= 520) {
      assert.ok(
        await e(
          `[0,1].every(i=>bar(i).innerText.includes("Recommended") && bar(i).innerText.includes("Discover") && source(i).clientWidth<=160)`,
        ),
      );
      await shot("sources-" + width);
    }
  }
  const previous = await e("first(1)");
  const trigger = '[data-pane="1"] [aria-label="Recommendation source"]';
  await click(trigger);
  await until("!!active()");
  await click(trigger);
  await until("!document.querySelector(':popover-open')");
  await e("source(1).focus()");
  await key("ArrowDown");
  await until("document.activeElement.role==='combobox' && options().length>0");
  assert.ok(await e("options().length < 30"), "Window long source lists");
  await key("End");
  await until("active()?.innerText.includes('Singles')");
  const fieldTop = await e(
    "document.activeElement.getBoundingClientRect().top",
  );
  await call("Input.insertText", { text: "drums SETS" });
  await until("active()?.innerText.includes('Key lock drums')");
  assert.equal(
    await e("document.activeElement.getBoundingClientRect().top"),
    fieldTop,
  );
  await shot("source-search");
  await key("Enter");
  await until(
    "first(1)===songs[6].id && result(0) && document.activeElement===source(1)",
  );
  assert.equal(await e("source(0).textContent"), "All tracks");
  await e("source(1).click()");
  const restored =
    "document.activeElement.value==='' && active()?.innerText.includes('Key lock drums')";
  await until(restored);
  await call("Input.insertText", { text: "no match here" });
  await until(
    "!options().length && !!document.querySelector(':popover-open [role=status]')",
  );
  // Reopen before the browser dispatches its queued popover toggle event.
  await e(`document.activeElement.dispatchEvent(
    new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true})
  ); source(1).click()`);
  await until(restored);
  await key("Escape");
  await until(
    "!document.querySelector(':popover-open') && document.activeElement===source(1) && first(1)===songs[6].id",
  );
  await size(1044, 900);
  await e("source(1).click()");
  await until("!!active()");
  await call("Input.insertText", { text: "2026" });
  await until("options().length===2");
  await key("ArrowDown");
  await key("ArrowUp");
  await until("active()?.innerText.includes('Playlist folder')");
  await key("Enter");
  await until("source(1).innerText.includes('2026') && first(1)===songs[6].id");
  await e("source(1).click()");
  await until("!!active()");
  await call("Input.insertText", { text: "singles" });
  await until(
    "options().length===1 && active()?.innerText.includes('Music folder')",
  );
  await click(":popover-open [role=option]");
  await until(
    "first(1)===songs[8].id && source(1).innerText.includes('Singles')",
  );
  await hit('[data-pane="1"] [aria-label="Discover"]');
  await until(
    "source(1).innerText.includes('Singles') && first(1)===songs[8].id",
  );
  await hit('[data-pane="1"] [aria-label="Recommended"]');
  await e("source(1).click()");
  await until("!!active()");
  await key("Home");
  await key("Enter");
  await until("source(1).innerText.includes('All tracks')");
  assert.equal(await e("first(1)"), previous);
  await e("source(1).click()");
  await until("!!active()");
  await call("Input.insertText", { text: "singles" });
  await until("options().length===1");
  await key("Enter");
  await until("source(1).innerText.includes('Singles')");
  await hit('[data-id="clear-filters-1"]');
  await until(
    "source(1).innerText.includes('All tracks') && first(1) === " +
      JSON.stringify(previous),
  );
  assert.ok(await e("!!bar(0).querySelector('.heldTarget')"));
  assert.deepEqual(await e("sent.filter(r=>r.cmd==='control')"), []);
}
try {
  await install(fixture);
  await navigate("library=20");
  await hit("[data-id=panes-splitX]");
  for (const i of [0, 1]) await show(i);
  await until('result(0)&&result(1)&&which(0)==="M"');
  assert.deepEqual(
    await e(
      "[...document.querySelectorAll('[data-pane=\"0\"] .recommendFor button')].map(b=>b.textContent)",
    ),
    ["M", "1", "2", "3", "4", "Playlist"],
  );
  assert.ok(
    await e(
      `document.querySelector('.recommendFor button[aria-label="Deck 4 is empty"]').disabled`,
    ),
  );
  assert.equal(
    await e(
      "!!document.querySelector('.discoveryBar select[aria-label=\"Performance history\"]')",
    ),
    false,
  );
  assert.match(
    await e("document.querySelector('.recommendationReason').innerText"),
    /Same key|174 BPM/,
  );
  await hit('[data-id="filters-0"]');
  await until(
    "!!document.querySelector('.filterCard:popover-open [data-id=history-livePair]')",
  );
  await shot("history-filters");
  await hit(".filterCard:popover-open [data-id=history-livePair]");
  await until("!first(0)&&result(1)");
  await hit(".filterCard:popover-open [data-id=applyFilters]");
  await hit('[data-id="clear-filters-0"]');
  await until("result(0)&&result(1)");
  await pin(0, 1);
  await e("start(1)");
  await until(
    'which(0)==="1"&&result(0)&&first(1)&&!result(1)&&which(1)==="M"',
  );
  assert.ok(await e("eligible(0)&&eligible(1)&&fits()"));
  await shot("pinned");
  await e("swap()");
  await until('!!document.querySelector(".heldTarget") && result(0)');
  assert.match(
    await e('document.querySelector(".heldTarget").innerText'),
    /Orchard/,
  );
  await pin(0, 0);
  await until('which(0)==="M"&&first(0)===first(1)&&!result(0)');
  assert.deepEqual(await e("sent.filter(r=>r.cmd==='control')"), []);
  await size(880, 800);
  await until("fits()");
  await navigate("library=20&decks=8&more");
  await show(0);
  await until(
    "document.querySelector('.moreTargets select option[value=\"5\"]')?.disabled===false",
  );
  assert.ok(
    await e(
      "document.querySelector('.moreTargets select option[value=\"4\"]').disabled",
    ),
  );
  await e(
    "(()=>{const m=document.querySelector('.moreTargets select');m.value='5';m.dispatchEvent(new Event('change',{bubbles:true}))})()",
  );
  await until(
    '!!document.querySelector(".moreTargets.active") && !!first(0) && !result(0)&&fits()',
  );
  await shot("more");
  await checkSourcePicker();
  console.log(
    "Independent panes, pins, empty decks, Master, compact toolbar and source search passed",
  );
} finally {
  await dispose();
}
