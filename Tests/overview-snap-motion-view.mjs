import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

// Hold the real UI's request open while the audio clock keeps sending the
// old position. Inspect what it sends to the scrolling waveform worker,
// alongside the independently drawn whole-track needle.
const { call, install, navigate, e, until, dispose } = await openDesk(
  "overview-snap-motion",
  process.argv[2],
  () => process.argv[3],
);
const source =
  mock +
  `
{
  const b=snap.view.board,[lead,follow]=b.decks;
  snap.room.online=true;
  b.tempo_master=0;
  Object.assign(lead, {playing:true,pos:40.125*48000});
  Object.assign(follow, {pos:160*48000,sync:true,leader:0});
  for (const [i,bpm] of [120,100].entries()) {
    Object.assign(b.decks[i].marks, {bpm,drop:0});
    songs[i].marks.bpm=bpm;
    songs[i].phrases=[];
    delete songs[i].primary_drop;
  }
  localStorage.setItem("selecta-control-choices-v1",JSON.stringify({live:true,mute:true}));
  const origin=performance.now(), old=window.__TAURI_INTERNALS__.invoke;
  window.overview=()=>document.querySelector('[data-point=overview1]');
  window.samples=[];
  window.ticks=0;
  window.ack=false;
  window.applied=false;
  window.nudged=0;
  window.__TAURI_INTERNALS__.invoke=async(cmd,args)=>{
    if(cmd==="request" && args.req.change?.op==="align_point"){
      window.choice=args.req.change;
      return new Promise(resolve=>window.accept=()=>{window.ack=true;resolve(null)});
    }
    if(cmd!=="transport_view")return old(cmd,args);
    const begin=performance.now();
    await new Promise(done=>setTimeout(done,32));
    const t=(begin+performance.now())/2;
    const pos=lead.pos+(t-origin)*48;
    window.ticks++;
    return {at:Math.round(t*48),levels:snap.view.levels,decks:b.decks.map((d,i)=>{
      if(i===0)return {...d,pos,speed:1,remaining:0};
      if(i===1 && window.applied) return {...d,
        pos:choice.value+(pos-choice.align.at)*1.2+nudged,speed:1.2,remaining:0,starts:2};
      return {...d,speed:0,remaining:0};
    })};
  };
  const WorkerClass=window.Worker;
  window.Worker=class extends WorkerClass {
    postMessage(m,...rest){
      if(m?.op==="tick" && m.frame) {
        window.leader=m.frame.decks[0].pos;
        if(window.track) {
          const head=m.frame.decks[1];
          // Read after the other listeners on this packet, before the paint.
          const row={pos:head.pos, speed:head.speed, leader, ack, applied, nudged};
          queueMicrotask(()=>{
            const r=overview().getBoundingClientRect();
            const x=overview().querySelector(".needle").getBoundingClientRect().x-r.x+1;
            samples.push({...row,x,width:r.width,elapsed:performance.timeOrigin+performance.now()-m.frame.when});
          });
        }
      }
      return super.postMessage(m,...rest);
    }
  };
  document.addEventListener("pointerup",()=>window.track=true,{capture:true,once:true});
}
`;
try {
  await install(source);
  await navigate("decks=2");
  await until(
    'window.ticks > 3 && window.leader && !!overview()?.querySelector(".overviewSnap")',
  );
  const { x, y } = await e(`(()=>{
    const r=overview().getBoundingClientRect();
    return {x:Math.round(r.left+((leader/48000+64)*1.2/300)*r.width)+5,y:r.top+r.height/2};
  })()`);
  const mouse = (type) =>
    call("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  await mouse("mouseMoved");
  await until('!!overview().querySelector(".overviewSnap:not([hidden])")');
  await mouse("mousePressed");
  await mouse("mouseReleased");
  await until("!!window.choice && samples.length>=2");
  // The queue is deliberately longer than the ordinary seek timeout.
  await e("new Promise(resolve=>setTimeout(resolve,720))");
  await e("accept()");
  await until("samples.filter(s=>s.ack).length>=3");
  await e("window.applied=true");
  await until("samples.filter(s=>s.applied).length>=4");
  // The first confirming packet must return control to the real transport.
  await e("window.nudged=9600");
  await until("samples.some(s=>s.nudged)");
  const { choice, samples } = await e("({choice,samples})");
  assert.equal(choice.overview_snap, "paused");
  assert.ok(
    samples.some((s) => !s.ack) && samples.some((s) => s.ack && !s.applied),
  );
  const errors = samples.map((s) => {
    const expected =
      choice.value + (s.leader - choice.align.at) * 1.2 + s.nudged;
    assert.equal(s.speed, 1.2, JSON.stringify(s));
    const needle =
      ((expected + s.elapsed * 48 * 1.2) * s.width) / (300 * 48000);
    return {
      frames: Math.abs(s.pos - expected),
      pixels: Math.abs(s.x - needle),
    };
  });
  assert.ok(
    errors.every((row) => row.frames < 1 && row.pixels < 1.25),
    JSON.stringify(errors),
  );
  assert.ok(samples.at(-1).pos > samples[0].pos + 30000);
  console.log("Moving snap", {
    packets: samples.length,
    first: errors[0],
    maxPixels: Math.max(...errors.map((s) => s.pixels)),
  });
} finally {
  await dispose();
}
