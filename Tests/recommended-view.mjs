// Match two different tracks while auditioning a third. No transport action
// or change to global Master should be needed to use either pane.
import assert from "node:assert/strict";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, navigate, until, e, dispose, size, shot } =
  await openDesk("recommended");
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
  await until("!!document.querySelector('.moreTargets select')");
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
  console.log(
    "Independent panes, paused and replaced tracks, empty decks, return to Master and overflow passed",
  );
} finally {
  await dispose();
}
