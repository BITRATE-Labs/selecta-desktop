// Channel colors from the actual meter pixels. No output or audio device.
import assert from "node:assert/strict";
import console from "node:console";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const { install, navigate, e, until, shot, dispose, size } =
  await openDesk("meters");
const signals =
  mock +
  `
{
  const raw = __TAURI_INTERNALS__.invoke, levels=snap.view.levels;
  const linear=db=>10**(db/20);
  levels.master=1;
  levels.phones=linear(-0.1);
  levels.pre_fader=[0,1.8,4.9,5.9].map(linear).concat([0,0,0,0]);
  levels.pre_rms=[-3,-3.9,-1.2,-0.3].map(linear).concat([0,0,0,0]);
  snap.view.board.decks[0].playing=true;
  window.pixels=label=>{
    const el=document.querySelector('.vu.vertical[aria-label^="'+label+'"]');
    const c=el?.querySelector("canvas");
    if(!c || !c.height || !c.width)return;
    const data=c.getContext("2d").getImageData(c.width>>1,0,1,c.height).data;
    const rgb=Array.from({length:c.height},(_,i)=>data.slice(i*4,i*4+3).join(","));
    const y=rgb.findIndex(s=>s!=="50,58,64");
    return {top:rgb[y],height:c.height,at:y,red:rgb.includes("255,87,89"),label:el.getAttribute("aria-valuetext")};
  };
  __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    if(cmd!=="transport_view") return raw(cmd,a);
    const at=Math.round(performance.now()*48);
    return {at,load:[7,13],levels,decks:snap.view.board.decks.map(d=>({
      id:d.id,rev:d.rev,pos:d.pos,speed:0,remaining:0,loop_in:0,loop_out:0,starts:d.starts
    }))};
  };
}
`;

try {
  await install(signals);
  await size(1500, 940);
  await navigate("library=20");
  await until('pixels("Channel 4")?.red && pixels("Master peak")?.red');
  for (const [i, db] of [0, 1.8, 4.9, 5.9].entries()) {
    const read = await e('pixels("Channel ' + (i + 1) + '")');
    assert.equal(read.top, i === 3 ? "255,87,89" : "255,159,80");
    assert.equal(read.red, i === 3);
    assert.ok(Math.abs(read.at - (1 - (45 + db) / 53) * read.height) < 1);
    assert.ok(read.label.includes(db.toFixed(1) + " dB peak"), read.label);
  }
  await shot("peaks");
  console.log(
    "Full scale through +4.9 dB stays orange. Boost, master and numeric readings passed.",
  );
} finally {
  await dispose();
}
