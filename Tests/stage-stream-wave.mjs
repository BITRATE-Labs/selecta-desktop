// Exercise the waveforms of the Stage on a clear picture with made-up decks.
// node Tests/stage-stream-wave.mjs [folder for pictures]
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
assert.throws(
  () => parseLayout({ zones: [{ ...strip, waveAlign: "side" }] }),
  /waveAlign/,
);
const legacy = { id: strip.id, content: strip.content, rect: strip.rect };
const [old] = parseLayout({ zones: [legacy] }).zones;
assert.equal(old.waveStyle, "standard");
assert.equal(old.waveBackground, undefined);
for (const waveBackground of [-1, 1.01, "0", false, null])
  assert.throws(
    () => parseLayout({ zones: [{ ...strip, waveBackground }] }),
    /waveBackground/,
  );
assert.throws(
  () => parseLayout({ zones: [{ ...strip, waveStyle: "other" }] }),
  /waveStyle/,
);

const pictures = process.argv[2];
if (pictures) mkdirSync(pictures, { recursive: true });
await component(
  {
    html: "<style>body{margin:0;overflow:hidden;background:#241a4d}canvas{display:block;width:100vw}</style><canvas></canvas>",
    contents: `
    import {drawWaveform} from "./src/stage-decks";
    import {parseLayout} from "./src/stage-layout";
    import {laneCount} from "./src/stage-lanes";
    import {stageTracks} from "./src/stage-tracks";
    import {beatFrames, demoPacket, fakeBins} from "./src/stage-demo";
    const screen=document.querySelector("canvas");
    const ctx=screen.getContext("2d",{willReadFrequently:true});
    const deck=demoPacket(20*beatFrames).decks[0];
    const bins=Array.from({length:8},(_,i)=>fakeBins("demo-"+i));
    // Shapes are painted once per tile, words once per track.
    const work={fills:0,words:[]};
    const pen=OffscreenCanvasRenderingContext2D.prototype;
    for(const [name,note] of [["fill",()=>work.fills++],["fillText",(t)=>work.words.push(t)]]){
      const real=pen[name];
      pen[name]=function(...args){note(...args);return real.apply(this,args)};
    }
    let tracks, layout, t;
    window.start=(zone={},width=1280,colors)=>{
      screen.width=width; screen.height=width*9/16;
      layout=parseLayout({size:[1280,720],deck_colors:colors,zones:[{...${JSON.stringify(strip)},...zone}]});
      t=0;
      tracks=stageTracks(false,id=>({bins:bins[Number(id.slice(-1))]}));
      tracks.beginAt(0);
      work.fills=0; work.words=[];
    };
    // Play for a while and report the rows of the picture that hold anything.
    window.play=(ms,rows,{lanes=4,master=.8}={})=>{
      const z=layout.zones[0], scale=screen.width/1280;
      let first=-1, before=0;
      for(const end=t+ms;t<end;){
        t+=20;
        const p={at:t*48,count:8,lanes,master,cross:0,decks:Array.from({length:8},(_,i)=>{
          const on=!!rows[i];
          return {...deck,id:on?"demo-"+i:"",length:on?deck.length:0,private:false,playing:on,fader:1,
            level:.8,title:"Track "+(i+1),artist:"Artist "+(i+1),pos:(20-i)*beatFrames+t*48,...rows[i]};
        })};
        tracks.rank(p,t);
        ctx.resetTransform();
        ctx.clearRect(0,0,screen.width,screen.height);
        ctx.scale(scale,scale);
        ctx.translate(z.x,z.y);
        before=work.fills;
        drawWaveform(ctx,z,{count:8,lanes:laneCount(lanes,p.decks),t,deck:tracks.deckViews(p,t)},z.w,z.h,layout);
        if(first<0) first=work.fills;
      }
      const {data,width:W,height:H}=ctx.getImageData(0,0,screen.width,screen.height);
      const at=(x,y)=>Array.from(data.slice(4*(y*W+x),4*(y*W+x)+4));
      const spans=[]; let open=-1;
      // The light at the playhead is as tall as its lane, whatever plays.
      const mid=Math.round(W/2);
      for(let y=0;y<=H;y++){
        const lit=y<H&&at(mid,y)[3]>40;
        if(lit&&open<0) open=y;
        if(!lit&&open>=0){spans.push([open,y].map(v=>Math.round(v/scale)));open=-1}
      }
      let left=0,right=0,edge=0;
      for(let y=0;y<H;y++)for(let x=0;x<W;x++){
        const a=data[4*(y*W+x)+3];
        if(x<4||x>=W-4)edge=Math.max(edge,a);
        else if(x>W*.2&&x<W*.45)left+=a; else if(x>W*.55&&x<W*.8)right+=a;
      }
      return {spans,left,right,edge,words:work.words,fills:work.fills,
        centre:spans.map(([a,b])=>at(mid,Math.round((a+b)/2*scale)))};
    };
    window.painted=()=>work.fills;
  `,
  },
  async ({ call, read, navigate, until, logs }) => {
    await navigate();
    await until("!!window.play");
    const start = (...args) =>
      read("start(" + args.map((a) => JSON.stringify(a)).join(",") + ")");
    const play = (...args) =>
      read("play(" + args.map((a) => JSON.stringify(a)).join(",") + ")");
    async function save(name) {
      if (!pictures) return;
      const { data } = await call("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(pictures, name + ".png"), Buffer.from(data, "base64"));
    }
    // A loud beat behind the light moves the edge by a pixel or two. The next
    // lane is 46 away.
    const same = (seen, wanted) =>
      assert.ok(
        seen.length === wanted.length &&
          seen.flat().every((v, i) => Math.abs(v - wanted.flat()[i]) <= 3),
        JSON.stringify([seen, wanted]),
      );
    const tops = (seen) => seen.spans.map(([a]) => a);
    const off = { fader: 0 };
    const zoneTop = strip.rect[1],
      zoneEnd = strip.rect[1] + strip.rect[3];

    // One track is as small as four, and every deck keeps its place.
    for (const width of [1280, 1920, 3840]) {
      await call("Emulation.setDeviceMetricsOverride", {
        ...{ width, height: (width * 9) / 16 },
        ...{ deviceScaleFactor: 1, mobile: false },
      });
      await start({}, width);
      const all = await play(1000, [{}, {}, {}, {}]);
      assert.equal(all.spans.length, 4);
      assert.ok(all.spans.every(([a, b]) => a >= zoneTop && b <= zoneEnd));
      assert.ok(all.spans.every(([a, b]) => b - a > 12 && b - a <= 47));
      assert.ok(
        all.centre.every((c) => Math.min(...c) > 240),
        "the playhead",
      );
      assert.ok(all.left < all.right * 0.8, "the played part is dimmer");
      assert.ok(all.edge < 30, "the ends fade out");
      assert.deepEqual(all.words, [], "no names unless asked");
      await save("four-" + width);
      for (let i = 0; i < 4; i++) {
        const alone = await play(
          4000,
          [0, 1, 2, 3].map((n) => (n === i ? {} : off)),
        );
        same(alone.spans, [all.spans[i]]);
        if (!i) await save("one-" + width);
      }
    }
    await call("Emulation.setDeviceMetricsOverride", {
      ...{ width: 1280, height: 720, deviceScaleFactor: 1, mobile: false },
    });

    // A track comes, both play, the first leaves after two seconds.
    await start();
    const [one] = (await play(1000, [{}, off], { lanes: 2 })).spans;
    const both = await play(1000, [{}, {}], { lanes: 2 });
    same([both.spans[0]], [one]);
    assert.equal(both.spans.length, 2);
    const cut = await play(1500, [off, {}], { lanes: 2 });
    same(cut.spans, both.spans);
    same((await play(200, [{}, {}], { lanes: 2 })).spans, both.spans);
    const gone = await play(3000, [off, {}], { lanes: 2 });
    same(gone.spans, [both.spans[1]]);
    assert.deepEqual((await play(3000, [off, off], { lanes: 2 })).spans, []);

    // A deck beyond those in view makes room, and the others glide there.
    await start();
    const pair = await play(1000, [{}, {}], { lanes: 2 });
    const moving = await play(40, [{}, {}, {}], { lanes: 2 });
    const settled = await play(1500, [{}, {}, {}], { lanes: 2 });
    assert.ok(tops(moving)[0] < tops(pair)[0]);
    assert.ok(tops(moving)[0] > tops(settled)[0]);
    assert.equal(settled.spans.length, 3);
    await start();
    const eight = await play(1000, Array(8).fill({}), { lanes: 8 });
    assert.equal(eight.spans.length, 8);
    await save("eight");

    // The layer decides where the lanes go. Only Fill uses its height.
    const place = async (waveAlign) => {
      await start({ waveAlign });
      return (await play(1000, [{}, {}], { lanes: 2 })).spans;
    };
    const [top, center, bottom, fill] = [
      ...[await place("top"), await place("center")],
      ...[await place("bottom"), await place("fill")],
    ];
    const last = (spans) => spans.at(-1)[1];
    assert.ok(top[0][0] < center[0][0] && center[0][0] < bottom[0][0]);
    assert.ok(zoneEnd - last(bottom) < 12 && top[0][0] - zoneTop < 12);
    assert.ok(fill[0][1] - fill[0][0] > 80);

    // Names are asked for, sized, and leave with their lane.
    const named = async (change, track = {}) => {
      await start({ trackNames: true, ...change });
      return (await play(1000, [track, {}])).words;
    };
    assert.deepEqual(await named(), [
      "Track 1",
      "Artist 1",
      "Track 2",
      "Artist 2",
    ]);
    await save("names");
    assert.deepEqual((await play(4000, [off, off])).spans, []);
    assert.deepEqual(await named({ titles: "never" }), []);
    assert.deepEqual(await named({}, { private: true }), [
      "Track 2",
      "Artist 2",
    ]);
    const long = await named({}, { title: "Long title ".repeat(16) });
    assert.ok(long[0].endsWith("…") && long[1] === "Artist 1");
    await save("long-name");

    // Nothing is painted twice: a frame between two tiles only copies.
    await start({ trackNames: true });
    await play(1000, [{}, {}]);
    const before = await read("painted()");
    await play(200, [{}, {}]);
    const during = (await read("painted()")) - before;
    // Seven shapes a tile, at most one new tile a deck in a fifth of a second.
    assert.ok(during <= 14, during + " shapes painted");

    // The bass keeps the deck's hue, the highs turn nearly white.
    await start({ waveStyle: "standard" });
    assert.equal((await play(200, [{}])).spans.length, 1);
    await save("standard");
    await start({ waveStyle: "stream", deck: 2 });
    assert.equal((await play(1000, [{}, {}])).spans.length, 1);
    await start({ waveStyle: "stream", deck: 2 });
    assert.equal((await play(1000, [{}, off])).spans.length, 0);

    for (const [track, out] of [
      [{}, { master: 0 }],
      [{ private: true }],
      [{ private: null }],
      [{ playing: false }],
      [off],
      [{ length: 0 }],
      [{ id: "" }],
    ]) {
      await start({ trackNames: true });
      const hidden = await play(1500, [track], out);
      assert.deepEqual([hidden.spans, hidden.words], [[], []]);
      assert.equal(hidden.left + hidden.right, 0);
    }
    assert.deepEqual(logs, []);
    console.log(
      "Fixed lanes, fades, names, privacy and tile reuse passed from 720p to 4K.",
    );
  },
);
