// The DJ tiles on the real Stage painter, with invented DJs and logos.
// node Tests/stage-djs-view.mjs [folder for pictures]
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { component } from "./component.mjs";

const pictures = process.argv[2];
if (pictures) mkdirSync(pictures, { recursive: true });
await component(
  {
    html: "<style>body{margin:0;overflow:hidden;background:#000}canvas{display:block;width:100vw}</style><canvas></canvas>",
    contents: `
    import {drawScene} from "./src/stage-draw";
    import {parseLayout} from "./src/stage-layout";
    import {streamLayout, drawListenerLink} from "./src/stream-layout";
    import {stageDjsNow} from "./src/dj-board";
    import {setLogoSource} from "./src/dj-logo";
    import orbit from "./src/stage-orbit.json";
    import {sceneControls} from "./src/visual-scenes";
    import {analyse,music} from "./src/stage-music";
    import {stageTracks} from "./src/stage-tracks";
    import {demoPacket, beatFrames, fakeBins} from "./src/stage-demo";
    import {logos,casts} from "./Tests/dj-logos.mjs";
    window.asked=[];
    setLogoSource(ref=>{asked.push(ref);return logos[ref]});
    const screen=document.querySelector("canvas");
    const ctx=screen.getContext("2d",{willReadFrequently:true});
    const tracks=stageTracks(false,(id)=>({bins:fakeBins(id)}));
    const packet=demoPacket(37.4*beatFrames);
    packet.decks=[...packet.decks,...packet.decks].map((d,i)=>({...d,id:"demo-"+i,playing:true,pos:(37.4-i*4)*beatFrames,private:false,level:.9-i*.08,
      title:["Paper Lanterns","Night Bus","Undertone","Glass Harbour","Slow Tide","Ember Row","Low Orbit","Last Ferry"][i],
      artist:["Orla Finch","Tern","Copper Yard","Ninefold"][i%4]}));
    tracks.beginAt(0);tracks.rank(packet,40);tracks.rank(packet,200);
    let made=0, texts=0;
    const create=document.createElement.bind(document);
    document.createElement=(kind,...args)=>{if(kind==="canvas")made++;return create(kind,...args)};
    const plain=(color,z={})=>parseLayout({...streamLayout,zones:[
      {id:"Visual",content:"blank",color,rect:[0,0,1280,720],inset:0},
      ...streamLayout.zones.slice(1).map(x=>x.id==="DJs"?{...x,...z}:x)]});
    let packed;
    sceneControls({...orbit,zones:orbit.zones.map(z=>["dmx","tv-front"].includes(z.id)?z:{...z,content:"blank",color:"#111827"})},
      undefined,{available:false},next=>{packed=parseLayout(next)},()=>{},()=>{}).toggle("djs",true);
    const layouts={orbit:packed,dark:plain("#241a4d"),light:plain("#dfe9f5"),
      wide:parseLayout({size:[660,230],zones:[{id:"a",content:"blank",color:"#241a4d",rect:[0,0,660,230],inset:0},
        {id:"DJs",content:"djs",overlay:true,inset:0,rect:[20,28,620,174]}]})};
    window.stage=({cast="logos",count=2,look="dark",width=1920,hidden=false,frames=1})=>{
      const layout=layouts[look];
      const h=Math.round(width*layout.h/layout.w);
      if(screen.width!==width)screen.width=width;
      if(screen.height!==h)screen.height=h;
      const djs=casts[cast].slice(0,count);
      const on=Math.min(count,8);
      const p={...packet,count:on,decks:packet.decks.slice(0,on).map(d=>({...d,private:hidden}))};
      stageDjsNow(djs);
      const frame={...p,when:200};
      let time=0;
      made=0;
      for(let i=0;i<frames;i++) {
        const deck=tracks.deckViews(p,200,frame);
        analyse(music,{t:200,count:p.count,view:(i)=>deck({deck:i}),master:1,cross:.5});
        const from=performance.now();
        drawScene(ctx,layout,{t:200,count:p.count,deck,frame,test:false,image:()=>undefined,clip:()=>"missing"});
        time=Math.max(time,performance.now()-from);
        if(look==="dark"||look==="light")drawListenerLink(ctx,"ABC123",false,200,music);
      }
      return {made,time};
    };
    // As the Stage page does: one paint per animation frame.
    window.settle=async(options,ms=1100)=>{
      if(!options.keep)stageDjsNow([]);
      const from=performance.now();
      let last;
      while(performance.now()-from<ms){last=stage(options);await new Promise(requestAnimationFrame)}
      return last;
    };
    window.board=()=>ctx.getImageData(960,54,893,486).data.reduce((a,v)=>(a*31+v)|0,7);
    window.painting=()=>{
      stageDjsNow([]);
      const from=performance.now();
      stageDjsNow(casts.logos);
      return Math.round(performance.now()-from);
    };
  `,
  },
  async ({ call, read, navigate, until, logs }) => {
    await navigate();
    await until("!!window.settle");
    const settle = (options, ms) =>
      read(`settle(${JSON.stringify(options)},${ms ?? 1100})`);
    const shot = async (name, width, height) => {
      if (!pictures) return;
      await call("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: width < 600 ? 3 : 1,
        mobile: false,
      });
      const { data } = await call("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(pictures, name + ".png"), Buffer.from(data, "base64"));
    };
    for (const look of ["dark", "light"])
      for (const cast of ["logos", "names", "extremes"])
        for (const count of [1, 2, 3, 4, 5, 8]) {
          if (look === "light" && count % 2 && count > 1) continue;
          const last = await settle({ cast, count, look });
          assert.equal(last.made, 0, "a settled frame makes no canvas");
          await shot(["stage", look, cast, count].join("-"), 1920, 1080);
          if (cast !== "names" && look === "dark")
            await shot(["stage", "phone", cast, count].join("-"), 390, 220);
        }
    for (const count of [1, 2, 4, 8]) {
      await settle({ look: "wide", count, width: 1320 });
      await shot("stage-wide-" + count, 1320, 460);
    }
    const asked = await read("asked");
    assert.equal(new Set(asked).size, asked.length, "each logo is read once");

    // Loud music, a new visual or time passing never touches a tile.
    await settle({ count: 8 });
    const board = await read("board()");
    await settle({ count: 8, keep: true });
    assert.equal(await read("board()"), board, "tiles stay as they are");
    await settle({ look: "orbit", count: 4 });
    await shot("stage-orbit-4", 1920, 1080);
    console.log("Painting 8 tiles took", await read("painting()"), "ms");
    assert.deepEqual(logs, []);
    console.log("DJ tiles passed on a stream, a wide screen and a phone.");
  },
);
