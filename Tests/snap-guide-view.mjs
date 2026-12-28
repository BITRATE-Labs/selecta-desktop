import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";
import assert from "node:assert/strict";
import console from "node:console";
const { install, navigate, e, until, dispose, shot } =
  await openDesk("snap-guide");
const code =
  mock +
  `
const b=snap.view.board,[lead,follow]=b.decks;
snap.room.online=true;b.tempo_master=0;
lead.playing=true;follow.pos=40*48000;
for(let i=2;i<8;i++)b.decks[i].length=0;
for(const [i,song] of songs.entries()){
 song.phrases=[{at:48000*(48+.5*i),kind:"drop",origin:"manual"}];delete song.primary_drop;
 song.mine={cues:[{at:48000*(48+.5*i),key:"first"}]};
}
window.land=which=>{
 const box=document.querySelector('[data-point='+which+']');
 const mark=box?.querySelector('.snapLanding:not([hidden])');
 if(!mark)return null;
 const rect=box.getBoundingClientRect();
 return {position:mark.getBoundingClientRect().x-rect.x, width:rect.width, beats: Number(box.dataset.beats), head: box.querySelector(".needle").getBoundingClientRect().x-rect.x+1, inert:getComputedStyle(mark).pointerEvents==="none"};
};
window.pick=()=>sent.filter(x=>x.change?.op==='align_point').at(-1)?.change;
window.runTo=t=>{lead.pos=t*48000;snap.token++};
window.snapPress=(delta=0)=>{
 snap.deck_settings.snap_cue=true;
 snap.navigation=[{op:"smart_snap",side:1,value:0,track:[follow.id,follow.rev+delta]}];
 snap.token++;
};
`;
async function check(expected) {
  const actual = await e('[land("wave1"),land("overview1")]');
  const [detail, overview] = actual;
  assert.ok(detail.inert && overview.inert);
  const difference = detail.position - detail.head;
  const offset = ((expected * 174) / 60 / detail.beats) * detail.width;
  assert.ok(
    Math.abs(offset - difference) < 1.5,
    JSON.stringify({ actual, offset }),
  );
  assert.ok(
    Math.abs(overview.position - ((40 + expected) * overview.width) / 300) <
      1.5,
  );
  console.log(
    "Detail",
    difference.toFixed(2),
    "px. Expected",
    offset.toFixed(2),
    "px. Overview",
    overview.position,
    "px.",
  );
}
try {
  await install(code);
  await navigate("decks=2");
  await until('!!window.land && !!land("wave1") && !!land("overview1")');
  await check(0.5);
  await shot("landing");
  await e('document.querySelector("[data-id=smart-snap-1]").click()');
  await until("!!pick()");
  const chosen = await e("pick()");
  assert.equal(chosen.align.leader, 0);
  assert.equal(chosen.side, 1);
  assert.equal(chosen.value - chosen.align.at, 0.5 * 48000);
  await e("snap.deck_settings.snap_cue=true; snap.token++");
  await until(
    `document.querySelector('[data-id=smart-snap-1]')?.dataset.midi==="b.hold"`,
  );
  await e("snapPress(1)");
  await until("!snap.navigation");
  await e("snapPress()");
  await until("pick()?.input === 'midi'");
  assert.deepEqual(await e("pick()"), { ...chosen, input: "midi" });
  assert.equal(
    await e("sent.filter(x=>x.change?.op==='align_point').length"),
    2,
  );
  const before = await e('land("wave1").position');
  await e("runTo(40.25)");
  await until('land("wave1")?.position>' + before);
  await check(0.75);
  await e("runTo(50)");
  await until('!land("wave1")&&!land("overview1")');
  await e("runTo(40)");
  await until('!!land("wave1")');
  await e("snap.view.board.decks[0].loop_out=44*48000;snap.token++");
  await until('!land("wave1")&&!land("overview1")');
  console.log(
    "Line tracks the button landing. Passed cues and loops remove both lines.",
  );
} finally {
  await dispose();
}
