// Four playing decks may not make the window build its layers again on every
// frame or beat, nor draw its tiles again on every frame. On a large screen that
// alone takes half of a 120 Hz frame. A line that moves by its style, a graph
// that is part of the page, or a label that just fits its box brings it back.
// A rule "a:has(b) c" or a new text node does the same for the styles.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { live } from "./live-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { edge, call, e, install, key, navigate, until, dispose } =
  await openDesk("window-work", process.argv[2], () => process.argv[3]);
const spectrum = `{
  const prior=__TAURI_INTERNALS__.invoke;
  __TAURI_INTERNALS__.invoke=async(cmd,a)=>a?.req?.cmd==="spectrum"
    ?{peak:-1,rms:-9,bands:Array.from({length:30},(_,i)=>-20-i-20*Math.random())}
    :prior(cmd,a);
}`;
// A recording that plays, for ?take.
const recording = `if(ask.has("take")){
  window.item=(k)=>document.querySelector('[data-id="'+k+'"]');
  const hz=48000,key="take-1-a",frames=100*80*hz,began=performance.now();
  const passages=Array.from({length:100},(_,i)=>({side:i%4,id:id(i%4),start:i*80*hz,end:i*80*hz+80*hz,bars:52}));
  const take={name:key,info:{frames,actor:"solo",replay:true,wav:true,started:1},passages,events:[],moments:[],favorite:null,folder:"Takes",complete:true};
  const prior=__TAURI_INTERNALS__.invoke;
  __TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    const r=a?.req;
    if(r?.cmd==="takes")return [take];
    if(r?.cmd==="recordings"&&r.action==="passages")return take;
    if(r?.cmd==="review"){snap.review={key,cursor:0,seeks:0,playing:true,inspect:{sound:snap.view.board,displayed:null,row:snap.view,last:null}};snap.token++;return take;}
    if(r?.cmd==="seek")window.sought=r.at;
    if(snap.review)snap.review.cursor=Math.round((performance.now()-began)*48);
    const reply=await prior(cmd,a);
    return cmd==="transport_view"&&snap.review?{...reply,review:true,seeks:0}:reply;
  };
}`;
try {
  await install(live + spectrum + recording);
  await navigate("library=200");
  await until("document.querySelectorAll('[data-track]').length>3");
  await e("[0,1,2,3].forEach(i=>desk.controller(i))");
  await until(
    '!!document.querySelector(".stacked .snapLanding:not([hidden])")',
  );
  await delay(1500);
  const traced = async (ms) => {
    const counts = {};
    let styled = 0;
    const ended = new Promise((done) => {
      const read = ({ data }) => {
        const { method, params } = JSON.parse(data);
        if (method === "Tracing.dataCollected")
          for (const { name, args } of params.value) {
            counts[name] = (counts[name] ?? 0) + 1;
            styled = Math.max(styled, args?.elementCount ?? 0);
          }
        if (method !== "Tracing.tracingComplete") return;
        edge.page.socket.removeEventListener("message", read);
        done();
      };
      edge.page.socket.addEventListener("message", read);
    });
    await call("Tracing.start", {
      traceConfig: {
        includedCategories: [
          "blink",
          "devtools.timeline",
          "disabled-by-default-devtools.timeline",
        ],
      },
    });
    await delay(ms);
    await call("Tracing.end");
    await ended;
    const frames = counts.Layerize;
    const layers = counts["PaintArtifactCompositor::Update"] ?? 0;
    const tiles = counts.RasterTask ?? 0;
    console.log({ frames, layers, tiles, styled });
    assert.ok(frames > 20, "The window draws");
    return { frames, layers, tiles, styled };
  };
  const steady = async (most = 1) => {
    const { frames, layers, tiles } = await traced(3000);
    assert.ok(layers < 15, `Layers built ${layers} times in 3 seconds`);
    assert.ok(
      tiles < most * frames + 60,
      `${tiles} tiles drawn in ${frames} frames`,
    );
  };
  await steady();

  // One element that comes or goes may not style all others again. One message
  // was enough for that, for as long as the window stayed open.
  await e('dispatchEvent(new CustomEvent("notice",{detail:"Moved"}))');
  await until('!!document.querySelector(".toast")');
  await e(`window.probe=setInterval(()=>{
    for(const at of [".deck.a",".crate",".mixer","footer"]){
      const one=Object.assign(document.createElement("i"),{hidden:true});
      document.querySelector(at).append(one);
      setTimeout(()=>one.remove(),50);
    }},100)`);
  const { styled } = await traced(1000);
  assert.ok(styled < 600, `${styled} elements styled for one that came`);
  await e("clearInterval(probe)");

  // A playing recording moves a line, a thumb and a clock.
  await navigate("library=200&take");
  await until("!!window.item?.('takes')");
  await e('item("takes").click()');
  await until("!!item('open-take-1-a')");
  await e('item("open-take-1-a").click()');
  await until("item('replay-clock')?.textContent>'00:01'");
  await steady(2);
  const review = await traced(1000);
  assert.ok(review.styled < 600, `${review.styled} elements styled at once`);

  // The thumb stays behind until it can be seen to move. What is done there
  // uses the time on the clock.
  const button = (text) =>
    `[...document.querySelectorAll(".timeline button")].find(x=>x.textContent.startsWith("${text}"))`;
  const behind = `item("replay-clock").textContent.split(":").reduce((n,x)=>n*60+ +x,0)-item("replay-slider").valueAsNumber/48000>.5`;
  await e(button("Trim") + ".click()");
  for (const [press, shown] of [
    ["Set start here", "In "],
    ["Set end here", "Out "],
  ]) {
    await until(button(press) + "?.disabled===false");
    const [clock, saved] = await e(`(async()=>{
      while(!(${behind}))await new Promise(requestAnimationFrame);
      const clock=item("replay-clock").textContent;
      ${button(press)}.click();
      await new Promise(requestAnimationFrame);
      return [clock,${button(shown)}.textContent.slice(${shown.length})];
    })()`);
    assert.equal(saved, clock, press);
  }
  await e(`(async()=>{
    item("replay-slider").focus();
    while(!(${behind}))await new Promise(requestAnimationFrame);
    window.before=item("replay-clock").textContent.split(":").reduce((n,x)=>n*60+ +x,0)*48000;
  })()`);
  await key("ArrowLeft");
  await until("window.sought!==undefined");
  const back = await e("before-sought");
  assert.ok(back < 9600, `One step back went ${back} frames back`);
} finally {
  await dispose();
}
