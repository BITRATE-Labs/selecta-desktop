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
const invoke=window.__TAURI_INTERNALS__.invoke;
window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
 if (cmd==="request"&&a.req.cmd==="cues"){sent.push(a.req);return null;}
 return invoke(cmd,a);
};
snap.room.online=true;b.tempo_master=0;
lead.playing=true;follow.pos=40*48000;
for(let i=2;i<8;i++)b.decks[i].length=0;
for(const [i,song] of songs.entries()){
 song.phrases=[{at:48000*(48+.5*i),kind:"drop",origin:"manual"}];delete song.primary_drop;
 song.mine={cues:[{at:48000*(48+.5*i),key:"first"}]};
}
window.land=(which,selector=".snapLanding")=>{
 const box=document.querySelector('[data-point='+which+']');
 const mark=box?.querySelector(selector+':not([hidden])');
 if(!mark)return null;
 const rect=box.getBoundingClientRect();
 const own=mark.getBoundingClientRect();
 return {position:own.x+own.width/2-rect.x, width:rect.width, beats: Number(box.dataset.beats), head: box.querySelector(".needle").getBoundingClientRect().x-rect.x+1, inert:getComputedStyle(mark).pointerEvents==="none"};
};
// The arrows are painted among the marks. Find the line of one by its color.
window.call=(which,[r,g,b],share=.4)=>{
 const canvas=document.querySelector('[data-point='+which+'] > canvas');
 const {width,height}=canvas;
 const row=canvas.getContext("2d").getImageData(0,Math.floor(height*share),width,1).data;
 const hits=[];
 for(let x=0;x<width;x++)if(row[4*x+3]===255&&Math.abs(row[4*x]-r)+Math.abs(row[4*x+1]-g)+Math.abs(row[4*x+2]-b)<9)hits.push(x);
 return hits.length?{position:(hits[0]+hits.at(-1)+1)/2,width}:null;
};
window.callAt=(ink,seconds)=>{
 const line=call("overview0",ink);
 return !!line&&Math.abs(line.position-(seconds/300)*line.width)<1.5;
};
// On a marker there is only the arrow, right beside the line of the marker.
window.arrowAt=(ink,seconds)=>{
 const {height}=document.querySelector('[data-point=overview0] > canvas');
 const arrow=call("overview0",ink,1-12/height);
 return !!arrow&&Math.abs(arrow.position-(seconds/300)*arrow.width)<12;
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
const previous = "[245,182,107]",
  next = "[115,235,210]";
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
  await e(`snap.view.board.decks[0].loop_out=0;
    snap.deck_settings.phrase_call=true; snap.token++`);
  const away = (64 * 60) / 174;
  await until(`document.querySelector('[data-id=memory-next0]')?.ariaLabel.startsWith("Next phrase")
    && callAt(${previous},${40 - away}) && callAt(${next},${40 + away})`);
  await shot("phrase-call");
  await e(`document.querySelector('[data-id=memory-next0]').click()`);
  await until(
    `sent.some(x=>x.action==="adjacent"&&x.forward&&x.side===0&&x.rev===snap.view.board.decks[0].rev)`,
  );
  await e("runTo(290)");
  await until(
    `!call("overview0",${next})&&document.querySelector('[data-id=memory-next0]').disabled`,
  );
  await e("snap.view.board.decks[0].playing=false; runTo(40)");
  await until(`document.querySelector('[data-id=memory-next0]')?.ariaLabel.startsWith("Next marker")
    && arrowAt(${next},48) && !callAt(${next},48)`);
  await e(
    "snap.deck_settings.phrase_call=false; snap.view.board.decks[0].playing=true; snap.token++",
  );
  await until(
    `document.querySelector('[data-id=memory-next0]')?.ariaLabel.startsWith("Next marker")`,
  );
  console.log(
    "Call on the master follows 16 bars. Pause and marker mode use the cue.",
  );
} finally {
  await dispose();
}
