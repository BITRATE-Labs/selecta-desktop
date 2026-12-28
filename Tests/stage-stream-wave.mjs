// Exercise the Stage painter and transport with the built-in synthetic decks.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { parseLayout } from "../src/stage-layout.ts";
import { streamLayout } from "../src/stream-layout.ts";
import { component } from "./component.mjs";

const strip = streamLayout.zones.find((z) => z.content === "waveform");
assert.ok(strip);
const legacy = { id: strip.id, content: strip.content, rect: strip.rect };
assert.equal(parseLayout({ zones: [legacy] }).zones[0].waveStyle, "standard");
assert.throws(
  () => parseLayout({ zones: [{ ...strip, waveStyle: "other" }] }),
  /waveStyle/,
);

const pictures = process.argv[2];
if (pictures) mkdirSync(pictures, { recursive: true });
await component(
  {
    html: "<style>body{margin:0;overflow:hidden}</style><canvas></canvas>",
    contents: `
    import {drawWaveform} from "./src/stage-decks";
    import {stageTracks} from "./src/stage-tracks";
    import {parseLayout} from "./src/stage-layout";
    import {beatFrames, demoPacket, fakeBins} from "./src/stage-demo";
    import {fabric} from "./src/stage-fabric";
    import {music} from "./src/stage-music";
    import {cornerMark} from "./src/stage-mark";
    const screen=document.querySelector("canvas");
    const ctx=screen.getContext("2d",{willReadFrequently:true});
    const packet=demoPacket(37.4*beatFrames);
    const bins=packet.decks.map(d=>fakeBins(d.id));
    const fill=ctx.fillText.bind(ctx), draw=ctx.drawImage.bind(ctx);
    const layouts=new Map(), surfaces=new WeakMap();
    let words, images, count=0;
    ctx.fillText=(text,x,y)=>{
      words.push({text,right:x+ctx.measureText(text).width});
      fill(text,x,y);
    };
    ctx.drawImage=(image,...args)=>{
      if(!surfaces.has(image)) surfaces.set(image,++count);
      images.push([image.width,image.height,surfaces.get(image)]);
      draw(image,...args);
    };
    window.paint=({width=1280, decks=[{},{}], master=1, zone={}, missing=false, time=0, colors})=>{
      const scale=width/1280;
      screen.width=width;
      screen.height=width*9/16;
      const spec={
        size:[width,screen.height],deck_colors:colors,zones:[{
          ...${JSON.stringify(strip)},rect:${JSON.stringify(strip.rect)}.map(n=>n*scale),
          titles:"audible", ...zone,
        }]
      };
      const key=JSON.stringify(spec);
      if(!layouts.has(key)) layouts.set(key,parseLayout(spec));
      const layout=layouts.get(key);
      const z=layout.zones[0];
      const p={...packet,master,count:decks.length,decks:decks.map((row,i)=>({
        ...packet.decks[i],private:false,title:"Track "+(i+1),
        pos:(37.4-i*6)*beatFrames,...row
      }))};
      const tracks=stageTracks(false,id=>missing ? undefined : {bins:bins[Number(id.slice(-1))]});
      tracks.beginAt(0);
      // Each original deck had an audible play before this frame.
      tracks.rank(packet,40);
      tracks.rank(p,200);
      const frame={...p,when:200};
      const s={count:p.count,t:200+time,frame,deck:tracks.deckViews(p,200+time,frame)};
      words=[]; images=[];
      Object.assign(music,{showBeat:37.4,energy:0.8,bass:0.7,brightness:1,pulse:0.75});
      fabric(ctx,200,width,screen.height,"simple",0);
      images=[];
      ctx.save();
      ctx.translate(z.x,z.y);
      drawWaveform(ctx,z,s,z.w,z.h,layout);
      ctx.restore();
      cornerMark(ctx,layout,0,{playing:false,energy:0,bass:0,pulse:0});
      const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data);
      const marker=pixel(width/2,z.y+z.h/2);
      const accents=[.25,.75].map(k=>pixel(width*.013,z.y+z.h*k));
      const sample=ctx.getImageData(width*.54,z.y,width*.38,z.h).data;
      let trace=0;
      for(let i=0;i<sample.length;i+=4) trace=(trace*31+sample[i])|0;
      return {words,images,marker,trace,accents};
    };
    window.peakMark=()=>{
      const layout=parseLayout({zones:[${JSON.stringify(strip)}]});
      const z=layout.zones[0];
      screen.width=layout.w; screen.height=layout.h;
      for(let t=0;t<400;t+=16){
        ctx.clearRect(1190,560,90,160);
        cornerMark(ctx,layout,t,{playing:true,energy:1,bass:1,pulse:1});
        const pixels=ctx.getImageData(1190,z.y,90,z.h).data;
        if(pixels.some((x,i)=>i%4===3 && x>100)) return false;
      }
      return true;
    };
  `,
  },
  async ({ call, read, navigate, until, logs }) => {
    await navigate();
    await until("!!window.paint");
    const paint = (options) => read("paint(" + JSON.stringify(options) + ")");
    async function save(name) {
      if (!pictures) return;
      const { data } = await call("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(pictures, name + ".png"), Buffer.from(data, "base64"));
    }
    const decks = [{ title: "Midnight Circuit" }, { title: "Echo Chamber" }];
    const texts = (result) => result.words.map((w) => w.text);
    for (const width of [1280, 1920, 3840]) {
      await call("Emulation.setDeviceMetricsOverride", {
        width,
        height: (width * 9) / 16,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const seen = await paint({ width, decks });
      assert.deepEqual(
        texts(seen),
        decks.map((d) => d.title),
      );
      assert.deepEqual(seen.marker, [255, 255, 255, 255]);
      assert.deepEqual(seen.accents, [
        [57, 220, 226, 255],
        [255, 152, 83, 255],
      ]);
      assert.equal(seen.images.length, 2);
      assert.ok(seen.images.every(([w, h]) => w <= 1920 && h <= 160));
      await save("mix-" + width);
    }
    await call("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const solo = await paint({ decks, zone: { waveStyle: "stream", deck: 2 } });
    assert.deepEqual(texts(solo), [decks[1].title]);
    assert.equal(solo.images.length, 1);
    await save("selected");
    const plain = await paint({ decks, zone: { titles: "never" } });
    assert.deepEqual(plain.words, []);
    assert.equal(plain.images.length, 2);
    await save("no-titles");
    const moved = await paint({ decks, time: 45, zone: { titles: "never" } });
    assert.notEqual(moved.trace, plain.trace);
    assert.deepEqual(moved.marker, plain.marker);
    assert.deepEqual(moved.images, plain.images);
    const custom = await paint({ decks, colors: ["#88ff55", "#ffaaff"] });
    assert.deepEqual(custom.accents, [
      [136, 255, 85, 255],
      [255, 170, 255, 255],
    ]);
    const standard = await paint({ decks, zone: { waveStyle: "standard" } });
    assert.deepEqual(standard.words, []);
    assert.equal(standard.images.length, 1);
    const crowded = await paint({
      decks: [
        { level: 0.2 },
        { level: 0.6 },
        { level: 0.9 },
        { level: 1, private: true },
      ],
    });
    assert.deepEqual(texts(crowded), ["Track 2", "Track 3"]);
    const long = await paint({ decks: [{ title: "Long title ".repeat(16) }] });
    assert.ok(
      long.words[0].text.endsWith("…") && long.words[0].right < 1280 * 0.35,
    );
    for (const options of [
      { master: 0 },
      { missing: true },
      { decks: [] },
      { decks: [{ private: true }], zone: { titles: "always" } },
      {
        decks: [{ playing: false }, { level: 0 }, { fader: 0 }, { length: 0 }],
      },
      { decks: [{ id: "" }, { private: null }, { id: "new-2", level: 0.01 }] },
    ]) {
      const hidden = await paint(options);
      assert.deepEqual(hidden.images, []);
      assert.deepEqual(hidden.words, []);
    }
    assert.deepEqual(logs, []);
    assert.ok(
      await read("peakMark()"),
      "The pulsing mark stays below the strip.",
    );
    console.log(
      "Stream waveforms, public sources, moving transport and centered playhead passed from 720p to 4K.",
    );
  },
);
