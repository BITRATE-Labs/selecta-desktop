import assert from "node:assert/strict";
import console from "node:console";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, size, shot, e, until, dispose, key } =
  await openDesk("replace-load");
const source =
  mock +
  `
{
const {invoke}=window.__TAURI_INTERNALS__;
snap.room.online=true;
window.asked=[];
window.notices=[];
window.addEventListener("notice",e=>notices.push(e.detail));
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 const c=a?.req?.change;
 if(a?.req?.cmd==="control"&&c?.op==="select"){asked.push(c);return null;}
 return invoke(cmd,a);
};
window.wake=()=>{snap.token++;window.dispatchEvent(new Event("desk-changed"))};
window.midi=(...n)=>{snap.navigation=n.map(([op,side=0,value=0])=>({op,side,value}));wake()};
window.btn=id=>document.querySelector('[data-id="'+id+'"]');
window.board=snap.view.board;
window.one=board.decks[0];
window.selectedRow=()=>document.querySelector('[data-pane="0"] .song.selected')?.dataset.position;
window.menu=()=>document.querySelector(".loadPrompt");
window.choice=()=>{const b=menu()?.querySelector("[data-current]");return b?.dataset.id||b?.getAttribute("aria-label")};
window.reason=()=>menu()?.querySelector(".loadReason")?.textContent;
}
`;

const midi = (...n) => e("midi(..." + JSON.stringify(n) + ")");
const load = ["load", 0],
  next = ["browse", 0, 1],
  previous = ["browse", 0, -1];
async function click(selector) {
  await until("!!(" + selector + ")");
  await e("(" + selector + ").click()");
  await delay(140);
}
async function prompt(reason = "Deck 1 is on Master") {
  await midi(load);
  await until("!!menu()");
  assert.equal(await e("reason()"), reason);
  assert.equal(await e("choice()"), "Cancel load");
}
async function checkRequest(count, mute, offMaster = false) {
  await until("asked.length===" + count);
  const c = await e("asked.at(-1)");
  assert.equal(c.side, 0);
  assert.equal(c.replace_before, 1);
  assert.equal(c.mute_on_load, mute);
  assert.equal(!!c.off_master_only, offMaster);
  assert.equal(await e("!!menu()"), false);
}

try {
  await install(source);
  await size(1366, 768);
  await navigate("playing&linked&library=30");
  await until(
    `!!document.querySelector('[data-pane="0"] [data-source="mine-1"]')`,
  );
  await delay(350);
  await click(
    `document.querySelector('[data-pane="0"] [data-source="mine-1"]')`,
  );
  await click(
    `document.querySelector('[data-pane="0"] .song[data-position="2"]')`,
  );
  await until("selectedRow()==='2'");

  // The load button and turn-and-press path consult the same pending selection.
  await e("snap.checking[0]=true");
  await midi(load);
  await until("notices.some(text=>text.includes('Deck 1 is checking a file'))");
  assert.equal(await e("asked.length"), 0);
  assert.equal(await e("!!menu()"), false);
  await e("snap.checking[0]=false");
  // The crossfader cuts deck 1 even when it leads the tempo.
  await midi(load);
  await checkRequest(1, false, true);

  // Quiet but routed. A second load with no turn must not replace it.
  await e("board.cross=0;one.fader=.001;wake()");
  await prompt();
  // The artwork can't eject the live track behind the question.
  await e("one.owner=snap.room.role;wake()");
  await until("btn('eject0')?.disabled");
  await midi(load);
  await until("!menu()");
  await until("!btn('eject0').disabled");
  assert.equal(await e("asked.length"), 1);
  await prompt();
  await midi(next);
  await until("choice()==='replace-live-0'");
  await shot("on-master");
  await midi(["backview"]);
  await until("!menu()");
  assert.equal(await e("selectedRow()"), "2");
  assert.equal(await e("asked.length"), 1);

  // A turn and a press can arrive in a single snapshot.
  await prompt();
  await midi(next, ["browsepress"]);
  await checkRequest(2, false);
  await prompt();
  await midi(previous, ["browsepush"]);
  await checkRequest(3, true);
  await prompt();
  await midi(next, next, load);
  await checkRequest(4, true);
  assert.equal(await e("selectedRow()"), "2");

  // A pending change to the fader counts, and the queued revision must
  // still match when the selector press arrives.
  await e(
    "one.fader=0;snap.plan=structuredClone(board);snap.plan.decks[0].fader=1;wake()",
  );
  await prompt();
  await e("snap.plan.decks[0].rev++");
  await midi(next, ["browsepress"]);
  await until("!menu()");
  assert.equal(await e("asked.length"), 4);
  await e("delete snap.plan;wake()");

  await click('btn("title-settings")');
  await click('btn("settings-decks")');
  await click('btn("load-off-master")');
  await click('btn("settings-back")');
  await size(1024, 650);
  await prompt("Deck 1 is playing");
  await shot("strict");
  await key("Escape");
  await until("!menu()");
  assert.equal(await e("asked.length"), 4);
  console.log(
    "Replacement prompts, Master routing, wheel actions and stale requests passed.",
  );
} finally {
  await dispose();
}
