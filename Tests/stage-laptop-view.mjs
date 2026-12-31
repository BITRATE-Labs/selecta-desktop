// Check the actual packed surfaces with a synthetic eight-deck packet.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";
import { component } from "./component.mjs";

const output = process.argv[2];
if (output) mkdirSync(output, { recursive: true });
const orbit = readFileSync("src/stage-orbit.json", "utf8");

async function checkDialCenters(card) {
  for (const hidden of [false, true]) {
    for (const scale of [2 / 3, 1, 1.25, 2]) {
      for (let deck = 0; deck < 8; deck++) {
        const result = await card({
          standard: true,
          hidden,
          scale,
          opts: { deck },
        });
        const [digit, left, right, top, bottom] = result.words[0];
        assert.equal(digit, String(deck + 1));
        assert(
          Math.abs((left + right) / 2 - 49) < 0.1,
          "Digit off center horizontally: " + digit,
        );
        assert(
          Math.abs((top + bottom) / 2 - 49) < 0.1,
          "Digit off center vertically: " + digit,
        );
      }
    }
  }
}

async function checkCardLimits(card) {
  for (const [width, height] of [
    [212, 116],
    [141, 77],
    [308, 88],
    [768, 288],
    [110, 180],
  ]) {
    for (const opts of [
      { artSize: 0, titleLines: 1, titleScale: 0.65 },
      { artSize: 0.4, titleLines: 3, titleScale: 1.5 },
      {},
    ]) {
      const { words } = await card({
        opts,
        width,
        height,
        multi: true,
        title: "The Long Signal " + "ABC".repeat(24) + " (Mix)",
        artist: "Ensemble ".repeat(17),
      });
      for (const [, x, right, y, bottom] of words)
        assert(
          x >= -1 && right <= width + 1 && y >= -1 && bottom <= height + 1,
          JSON.stringify({ width, height, opts, words }),
        );
      assert(words.length <= 2 + (opts.titleLines ?? 2));
    }
  }
}

await component(
  {
    html: "<style>body{margin:0}</style><canvas></canvas>",
    contents: `
 import {drawDeck} from "./src/stage-decks";
 import {performanceView} from "./src/stage-show";
 import {parseLayout} from "./src/stage-layout";
 import {demoPacket,beatFrames,fakeBins} from "./src/stage-demo";
 import {stageTracks} from "./src/stage-tracks";
 const canvas=document.querySelector("canvas");
 const c=canvas.getContext("2d",{willReadFrequently:true});
 const art=document.createElement("canvas");art.width=art.height=44;
 const p=art.getContext("2d");p.fillStyle="#3f4266";p.fillRect(0,0,44,44);p.fillStyle="#eca24f";p.beginPath();p.arc(22,22,16,0,Math.PI*2);p.fill();
 p.fillStyle="#151c28";p.fillRect(0,26,44,18);p.fillRect(19,0,3,44);
 const views=stageTracks(false,id=>({bins:fakeBins(id),cover:art}));
 const fill=c.fillText.bind(c), draw=c.drawImage.bind(c);
 let words,frames;
 c.fillText=(word,x,y)=>{
   const m=c.measureText(word);
   words.push([word,x-m.actualBoundingBoxLeft,x+m.actualBoundingBoxRight,y-m.actualBoundingBoxAscent,y+m.actualBoundingBoxDescent]);
   fill(word,x,y);
 };
 c.drawImage=(source,...args)=>{
    frames.push([source===art?"art":source instanceof OffscreenCanvas&&source.width===1024?"shell":"wave",...args]);
    draw(source,...args);
 };
 window.paint=({kind="laptop",beat=39,count=8,opts={},multi=false,hidden=false,heard=true,scale=1,missing=false,title="City Lights (Extended Mix)",artist="North Line",standard=false,width,height}={})=>{
   const l=parseLayout(${orbit});
   const z={...l.zones.find(v=>v.id===kind),...opts};
   const w=width??z.w,h=height??z.h;
   canvas.width=Math.round(w*scale);canvas.height=Math.round(h*scale);
   c.scale(canvas.width/w,canvas.height/h);
   const packet=demoPacket(beatFrames*beat);packet.count=count;packet.multipleDjs=multi;
   packet.decks=Array.from({length:count},(_,i)=>({...packet.decks[i%4],id:"mock"+i,title,artist,dj:"Mixer",loaded_by:"Guest name",private:hidden}));
   const deck=views.deckViews(packet,0);
   const scene={t:0,count,deck:zone=>{
     const d=deck(zone);if(!d)return;
     return {...d,heard,bins:missing?undefined:d.bins};
   }};
   words=[];frames=[];
   if(kind==="laptop")performanceView(c,z,scene,w,h,l);else drawDeck(c,standard ? z : {...z,display:"track"},scene,w,h,l);
   return {words,frames};
 };
 window.pixels=(top,bottom)=>{const bytes=c.getImageData(0,top,canvas.width,bottom-top).data;
 let hash=0;for(let i=0;i<bytes.length;i+=4) hash=(hash*31+bytes[i]+bytes[i+1]*3+bytes[i+2]*7)|0;return hash;};
`,
  },
  async ({ navigate, until, read }) => {
    await navigate();
    await until("!!window.paint");
    const paint = (options) => read("paint(" + JSON.stringify(options) + ")");
    const shot = async (name) => {
      if (!output) return;
      const data = await read(
        "document.querySelector('canvas').toDataURL().split(',')[1]",
      );
      writeFileSync(join(output, name + ".png"), Buffer.from(data, "base64"));
    };
    const first = await paint({});
    await shot("laptop");
    assert.equal(first.frames.filter((a) => a[0] === "wave").length, 8);
    assert.equal(first.frames.filter((a) => a[0] === "shell").length, 1);
    assert(!first.frames.some((a) => a[0] === "art"));
    assert.equal(
      first.words.filter(([v]) => v.includes("City Lights")).length,
      4,
    );
    assert(
      !first.words.some(([v]) =>
        /North Line|Guest name|Mixer|^PLAY$|^CUE$/.test(v),
      ),
    );
    for (const [, x, right, y, bottom] of first.words.filter(([v]) =>
      v.includes("City Lights"),
    )) {
      const left = x >= 310 ? 310 : 1;
      assert(x > left + 14 && right < left + 131 && y >= 110 && bottom <= 175);
    }
    const pixels = () =>
      read("[pixels(14,110),pixels(111,213),pixels(215,300)]");
    const a = await pixels();
    await paint({ beat: 41.4 });
    const b = await pixels();
    assert.notEqual(a[0], b[0]);
    assert.notEqual(a[1], b[1]);
    assert.equal(a[2], b[2]);
    assert.equal((await paint({ count: 2 })).frames.length, 3);
    assert.equal((await paint({ count: 0 })).frames.length, 1);
    assert.equal((await paint({ missing: true })).frames.length, 1);
    await paint({ scale: 2 / 3 });
    await shot("laptop-720");
    const card = (extra = {}) => paint({ kind: "deck-2", ...extra });
    const standard = await card({ standard: true });
    await shot("orbit-player");
    assert.equal(
      standard.words
        .slice(3)
        .map(([v]) => v)
        .join(" "),
      "City Lights (Extended Mix)",
    );
    await checkDialCenters(card);
    assert.deepEqual(
      standard.words.slice(3).map(([v]) => v),
      ["City Lights", "(Extended Mix)"],
    );
    for (const opts of [
      { hidden: true },
      { heard: false },
      { opts: { titles: "never" } },
    ]) {
      for (const result of [
        await paint(opts),
        await card({ ...opts, standard: true }),
      ])
        assert(!result.words.some(([v]) => /City Lights|North Line/.test(v)));
    }
    for (const titleLines of [1, 2, 3]) {
      const result = await card({
        standard: true,
        opts: { titleLines, titleScale: 1.5 },
        title: "Signal Fire ".repeat(10),
      });
      assert.equal(result.words.length, 3 + titleLines);
      assert(
        result.words
          .slice(3)
          .every(
            ([, x, right, y, bottom]) =>
              x >= 8 && right <= 204 && y >= 48 && bottom <= 99,
          ),
      );
    }
    await card({ standard: true, scale: 2 / 3 });
    await shot("orbit-player-720");
    const solo = await card();
    await shot("card");
    assert.equal(solo.words.length, 3);
    assert.equal(
      solo.words.map((r) => r[0]).join(" "),
      "City Lights (Extended Mix) North Line",
    );
    assert.equal(solo.frames[0][0], "art");
    assert(solo.frames[0][3] <= 212 * 0.19);
    const room = await card({ multi: true });
    await shot("card-room");
    assert.equal(room.words.at(-1)[0], "Guest name");
    for (const item of [solo, room])
      assert(item.words.every(([label]) => !/^D[1-4]|^DJ /.test(label)));
    const wide = await card({
      opts: { artSize: 0, titleScale: 1.18, titleLines: 3 },
      width: 360,
      height: 150,
    });
    assert.equal(wide.frames.length, 0);
    for (const config of [
      { hidden: true },
      { heard: false },
      { opts: { titles: "never" } },
    ]) {
      const hidden = await card({ ...config, multi: true });
      assert.equal(hidden.frames.length, 0);
      assert.equal(hidden.words.length, 1);
      assert.match(hidden.words[0][0], /^(ID|Up next)$/);
    }
    await checkCardLimits(card);
    await card({ scale: 2 / 3, multi: true });
    await shot("card-room-720");
    console.log(
      "The miniature desk, private fields, room credits and card bounds passed.",
    );
  },
);
