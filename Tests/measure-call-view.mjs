// Measure the composited picture, including a guide if it is a separate DOM
// layer. A late animation on the desk must not move it off the scrolling bar.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { call, install, navigate, e, until, dispose } = await openDesk(
  "measure-call",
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
  lead.playing=true;
  follow.playing=false;
  lead.pos=48000*31;
  snap.deck_settings.phrase_call=false;
  // Measure 17, then a deliberately late marker a quarter beat after 18.
  lead.marks={bpm:120,grid:0,cue:48000*32,drop:48000*34.125};
  songs[0].marks=lead.marks;
  songs[0].phrases=[];
  delete songs[0].primary_drop;
  const packed=ask.has("packed");
  if(packed){
    // At 1280 px and 16 beats the two red flags are exactly four pixels
    // either side of the drop. Offset the grid by a fraction of a pixel.
    const at=32*48000+113;
    Object.assign(lead.marks,{grid:113,cue:0,drop:0});
    lead.pitch=7.5;
    songs[0].phrases=[{at,kind:"drop",origin:"manual"}];
    catalog={local:{[lead.id]:{manual:false,pinned:[],hidden:[],cues:[
      {at:at-1200,key:"before"},{at:at+1200,key:"after"}
    ]}},linked:null};
    localStorage.removeItem("test.settings");
  }
  localStorage.setItem("selecta-desktop.desk.2",JSON.stringify({
    mode:"stack",pages:{stack:{waveNames:false,zoom:16,ruler:true,markers:packed,trackPhrases:true,autoCues:true,waveHeight:360}}
  }));
  const invoke=window.__TAURI_INTERNALS__.invoke;
  window.begin=0;
  window.ticks=0;
  window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
    if(cmd==="waveform")return new Uint8Array(2400).buffer;
    if(cmd!=="transport_view")return invoke(cmd,a);
    const t=performance.now(),speed=begin?1+lead.pitch/100:0,p=Math.round((t-begin)*48*speed);
    window.ticks++;
    return {at:Math.round(t*48),levels:snap.view.levels,decks:b.decks.map(d=>({
      ...d,pos:d.pos+(d.playing?p:0),speed:d.playing?speed:0,remaining:0
    }))};
  };
  window.wave=()=>document.querySelector("[data-point=wave0]");
  const raf=window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame=fn=>raf(t=>setTimeout(()=>fn(t),60));
}
`;

async function sample(clip) {
  const { data } = await call("Page.captureScreenshot", {
    format: "png",
    clip,
  });
  return e(`(async()=>{
    const img=await createImageBitmap(new Blob([Uint8Array.from(atob("${data}"),c=>c.charCodeAt(0))]));
    const ctx=new OffscreenCanvas(img.width,img.height).getContext("2d");
    ctx.drawImage(img,0,0);
    // A stop without a marker has a line. On a marker it only has its arrow.
    const row=ctx.getImageData(0,Math.floor(img.height*(ask.has("packed")?.64:.25)),img.width,1).data;
    const bar=img.width/4;
    const white=[],purple=[];
    const backs=[],nexts=[];
    // Lines are two or three pixels wide. Compare their middles.
    const middle=(hits)=>hits.length?(hits[0]+hits.at(-1)+1)/2:undefined;
    for(let x=0;x<img.width;x++){
      const [r,g,b]=row.subarray(x*4,x*4+3);
      if(g>140 && g-r>55 && g-b>10)nexts.push(x);
      if(r>145 && r-g>32 && g-b>30)backs.push(x);
      if(r>75 && g>75 && b>75 && Math.abs(r-b)<30)white.push(x+.5);
    }
    // The arrow and the deck's number lie over the phrase further down.
    // It is a dashed line, so look along one dash and one gap.
    const tall=Math.ceil(img.width/${clip.width}*6);
    const above=ctx.getImageData(0,Math.floor(img.height*.25),img.width,tall).data;
    for(let x=0;x<img.width;x++)
      for(let y=0;y<tall;y++){
        const at=(y*img.width+x)*4,[r,g,b]=above.subarray(at,at+3);
        // Ignore the partially covered outer pixel at fractional display scales.
        if(b-r>10 && r-g>12 && b-g>25 && r>145){purple.push(x);break;}
      }
    const back=middle(backs),next=middle(nexts);
    if(ask.has("packed")){
      const scale=img.width/1280;
      const needle=scale*(wave().querySelector(".needle").getBoundingClientRect().x-wave().querySelector("canvas").getBoundingClientRect().x+1);
      if(!purple.length || Math.abs(needle-purple[0])<16)return null;
      const phrase=middle(purple);
      // Above the CALL line, both memory flags must still be visible.
      const top=ctx.getImageData(0,Math.floor(img.height*.15),img.width,1).data;
      const red=(at,x=Math.floor(at))=>top[x*4]-top[x*4+1]>52 && top[x*4+2]-top[x*4+1]>8;
      const flag=x=>red(x-1)||red(x);
      return {back,next,phrase,flags:flag(phrase-4*scale)&&flag(phrase+4*scale)};
    }
    // The bar under the marker can be obscured. Measure against 18, the
    // adjacent unmarked downbeat, allowing for antialiasing on both edges.
    const cue=back??next;
    if(cue==null || cue>img.width/2)return null; // 17 is under the needle.
    const reference=white.filter(x=>Math.abs(x-cue-bar)<bar/6);
    if(!reference.length)return null;
    const x=reference.reduce((sum,p)=>sum+p,0)/reference.length;
    return {back,next,drift:cue-x+bar,late:back!=null&&next!=null?next-x-bar/16:null};
  })()`);
}

async function crossing(packed, scale = 1) {
  if (scale !== 1)
    await call("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 1300,
      deviceScaleFactor: scale,
      mobile: false,
    });
  await navigate(packed ? "decks=2&packed" : "decks=2");
  await until(
    `window.ticks>3 && ask.has("packed")===${packed} && wave()?.querySelector("canvas")?.width>500`,
  );
  if (packed) {
    await e(
      "wave().style.width=(1280+wave().offsetWidth-wave().clientWidth)+'px'",
    );
    await until(`wave().querySelector("canvas").width===${1280 * scale}`);
  }
  const clip = await e(`(()=>{
    const r=wave().querySelector("canvas").getBoundingClientRect();
    return {x:Math.round(r.x),y:Math.round(r.y),width:Math.round(r.width),height:Math.round(r.height),scale:1};
  })()`);
  await e("window.begin=performance.now()");
  const approach = [],
    passed = [];
  for (let i = 0; i < 65 && passed.length < (packed ? 8 : 4); i++) {
    const row = await sample(clip);
    if (!row) continue; // The needle covers the exact crossing.
    if (row.back == null) approach.push(row);
    else passed.push(row);
  }
  assert.ok(
    approach.length >= 4 && passed.length >= 3,
    JSON.stringify({ approach, passed }),
  );
  return { approach, passed };
}

try {
  await install(source, 1440, 1300);
  const { approach, passed } = await crossing(false);
  const drift = Math.max(
    ...[...approach, ...passed].map((r) => Math.abs(r.drift)),
  );
  assert.ok(drift < 1.75, JSON.stringify({ drift, approach, passed }));
  assert.ok(
    passed.every((r) => r.late != null && Math.abs(r.late) < 1.75),
    JSON.stringify(passed),
  );
  console.log("CALL across measure 17", {
    approaching: approach.length,
    passed: passed.length,
    maxDriftPx: drift,
  });
  for (const scale of [1, 1.25]) {
    const packed = await crossing(true, scale);
    for (const [rows, guide, gap] of [
      [packed.approach, "next", -4],
      [packed.passed, "back", 4],
    ]) {
      const offsets = rows.map((r) => r[guide] - r.phrase);
      assert.ok(
        rows.every((r) => r.flags),
        JSON.stringify(rows),
      );
      assert.ok(
        // The arrow stands beside its marker and never moves against it.
        new Set(offsets).size === 1 &&
          Math.abs(offsets[0] - gap * scale) <= 9 * scale,
        JSON.stringify({ scale, guide, offsets }),
      );
      console.log(guide, {
        scale,
        frames: offsets.length,
        offsets: [...new Set(offsets)],
      });
    }
  }
} finally {
  await dispose();
}
