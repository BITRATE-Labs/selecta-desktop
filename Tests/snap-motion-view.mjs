import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";
import assert from "node:assert/strict";
import console from "node:console";

const { install, navigate, e, until, dispose } = await openDesk("snap-motion");
const code =
  mock +
  `
{
  const b=snap.view.board,[lead,follow]=b.decks;
  snap.room.online=true;b.tempo_master=0;
  lead.playing=true;follow.pos=40*48000;
  for(let i=2;i<8;i++)b.decks[i].length=0;
  for(const [i,song] of songs.entries()){
    song.phrases=[{at:48000*(48+.5*i),kind:"drop",origin:"manual"}];delete song.primary_drop;
    song.mine={cues:[{at:48000*(48+.5*i),key:"first"}]};
  }
  const invoke=window.__TAURI_INTERNALS__.invoke;
  let origin=performance.now();
  window.go=()=>{origin=performance.now();window.started=origin;window.held=false};
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    if(cmd!=="transport_view")return invoke(cmd,a);
    if(window.held)return null;
    const begin=performance.now();
    await new Promise(done=>setTimeout(done,43));
    const t=(begin+performance.now())/2;
    return {at:Math.round(t*48),levels:snap.view.levels,decks:b.decks.map((d,i)=>({id:d.id,rev:d.rev,
      pos:d.pos+(d.playing?(t-origin)*48:0),speed:d.playing?1:0,
      remaining:0,loop_in:0,loop_out:0,starts:d.starts}))};
  };
  window.travel=ms=>new Promise(done=>{
    const lane=i=>document.querySelector('[data-point="'+i+'1"] .snapLanding:not(.overviewSnap)');
    const detail=lane('wave'),overview=lane('overview');
    const start=performance.now();
    const points=[];
    const left=el=>el.getBoundingClientRect().left;
    const frame=t=>{
      points.push([t,left(detail),left(overview)]);
      if(t-start<ms)requestAnimationFrame(frame);else done(points);
    };
    requestAnimationFrame(frame);
  });
}
`;
try {
  await install(code);
  await navigate("decks=2");
  await until(
    '!!document.querySelector("[data-point=wave1] .snapLanding:not([hidden])")',
  );
  await e("go()");
  await e("travel(240)");
  const points = await e("travel(1400)");
  for (const [i, lane] of [
    [1, "Detail"],
    [2, "Overview"],
  ]) {
    const deltas = points.slice(1).map((r, n) => r[i] - points[n][i]);
    const moving = deltas.filter((x) => x > 0).length;
    const progress = points.at(-1)[i] - points[0][i];
    console.log(
      lane,
      JSON.stringify({
        frames: deltas.length,
        moving,
        progress,
        minimum: Math.min(...deltas),
        maximum: Math.max(...deltas),
      }),
    );
    assert(progress > 1);
    assert(
      moving > deltas.length * 0.82,
      "The line should advance between audio reports on both waveform scales",
    );
    assert(
      Math.min(...deltas) > -0.1,
      "Steady playback never pulls the line back",
    );
  }
  await e("window.held=true;travel(375)");
  const stopped = await e("travel(150)");
  for (const i of [1, 2])
    assert.equal(
      stopped[0][i],
      stopped.at(-1)[i],
      "No projection past the clock horizon",
    );
} finally {
  await dispose();
}
