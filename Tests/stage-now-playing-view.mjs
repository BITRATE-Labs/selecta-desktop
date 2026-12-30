// Render the viewer's layer in a disposable browser, with synthetic Stage packets.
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
    html: "<style>body{margin:0;overflow:hidden}</style><canvas></canvas>",
    contents: `
    import {drawDeck} from "./src/stage-decks";
    import {stageTracks} from "./src/stage-tracks";
    import {parseLayout} from "./src/stage-layout";
    import {demoPacket} from "./src/stage-demo";
    import {cornerMark} from "./src/stage-mark";
    const screen = document.querySelector("canvas");
    const ctx = screen.getContext("2d", {willReadFrequently:true});
    const base = demoPacket(0).decks[0];
    const fill = ctx.fillText.bind(ctx);
    let words;
    ctx.fillText = (text,x,y) => {
      const matrix = ctx.getTransform();
      const width = ctx.measureText(text).width;
      const left = x - (ctx.textAlign==="center" ? width/2 : ctx.textAlign==="right" ? width : 0);
        const px=Number(ctx.font.match(/([0-9.]+)px/)[1]);
        words.push({text,color:ctx.fillStyle,px,left:left*matrix.a+matrix.e,right:(left+width)*matrix.a+matrix.e});
      fill(text,x,y);
    };
      window.paint=({width=1280, decks=[], titles="audible", bright=false, colors, master=1,streamPreset=false})=>{
      screen.width=width;
      screen.height=width*9/16;
      ctx.scale(width/1280,width/1280);
        ctx.fillStyle=bright?"#c1edff":"#182335";
      ctx.fillRect(0,0,1280,720);
      ctx.strokeStyle=bright?"#0b4a7030":"#7a93ff65";
      ctx.lineWidth=9;
      for(let i=0;i<22;i++) {
        ctx.beginPath();
        ctx.ellipse(715,360,240+i*33,134+i*12,Math.PI*i/36,0,Math.PI*2);
        ctx.stroke();
      }
        const layout=parseLayout({size:[1280,720],streamPreset,deck_colors:colors,zones:[
        {id:"Playing1",content:"deck",overlay:true,display:"playing",inset:0,titles,
          rect:[1280*.035,720*.41,1280*.26,720*.36]}
      ]});
      const packet={at:0,count:decks.length,master,decks:decks.map((row,i)=>({
        ...base,id:"deck-"+i,title:"Track "+(i+1),loaded_by:undefined,...row
      }))};
      const tracks=stageTracks(false,()=>undefined);
      // All decks were audible before the mute or a handoff.
      tracks.rank({...packet,master:1,decks:packet.decks.map(d=>({...d,level:1}))},performance.now()-40);
      tracks.rank(packet,performance.now());
      words=[];
      const zone=layout.zones[0];
      ctx.save();
      ctx.translate(zone.x,zone.y);
      drawDeck(ctx,zone,{count:packet.count,t:0,deck:tracks.deckViews(packet,0)},zone.w,zone.h,layout);
      ctx.restore();
      cornerMark(ctx,layout,0,{playing:false,energy:0,bass:0,pulse:0});
      return words;
    };
  `,
  },
  async ({ call, read, navigate, until, logs }) => {
    await navigate();
    await until("!!window.paint");
    const paint = (options) => read("paint(" + JSON.stringify(options) + ")");
    const pair = [
      { title: "Midnight Circuit", loaded_by: "First", dj: "Second" },
      { title: "Echo Chamber", loaded_by: "First" },
    ];
    for (const width of [1280, 1920, 3840]) {
      await call("Emulation.setDeviceMetricsOverride", {
        width,
        height: (width * 9) / 16,
        deviceScaleFactor: 1,
        mobile: false,
      });
      const rows = await paint({ width, decks: pair, bright: width === 1920 });
      assert.deepEqual(
        rows.map((r) => r.text),
        ["1", "Midnight Circuit", "Second", "2", "Echo Chamber", "First"],
      );
      assert.equal(rows[1].color, "#39dce2");
      assert.equal(rows[4].color, "#ff9853");
      assert.ok(
        rows.every((r) => r.left >= width * 0.035 && r.right <= width * 0.295),
      );
      if (pictures) {
        const { data } = await call("Page.captureScreenshot", {
          format: "png",
        });
        writeFileSync(
          join(pictures, "playing-" + width + ".png"),
          Buffer.from(data, "base64"),
        );
      }
    }
    const stream = await paint({
      streamPreset: true,
      decks: [
        { ...pair[0], artist: "Night Lines" },
        { ...pair[1], artist: "" },
      ],
    });
    assert.deepEqual(
      stream.map((r) => r.text),
      ["1", "Midnight Circuit", "Night Lines", "2", "Echo Chamber"],
    );
    const crowded = Array.from({ length: 8 }, () => ({
      title: "Long track title ".repeat(8),
      dj: "Long credit ".repeat(4),
    }));
    const rows = await paint({
      decks: crowded,
      colors: ["#000", "#ffffff"],
      bright: true,
    });
    assert.equal(rows.length, 24);
    assert.ok(
      rows.every((r) => r.left >= 1280 * 0.035 && r.right <= 1280 * 0.295),
    );
    assert.ok(rows[1].text.endsWith("…") && rows[2].text.endsWith("…"));
    for (let i = 0; i < rows.length; i += 3) {
      const [badge, title, credit] = rows.slice(i, i + 3);
      assert.ok(title.px >= 14 && credit.px >= 14);
      assert.ok(badge.right < title.left && title.right < credit.left);
    }
    assert.notEqual(rows[1].color, "#000000");
    assert.deepEqual(await paint({ decks: pair, titles: "never" }), []);
    assert.deepEqual(await paint({ decks: pair, master: 0 }), []);
    assert.deepEqual(
      await paint({
        decks: [
          { playing: false },
          { level: 0 },
          { length: 0 },
          { id: "" },
          { fader: 0 },
          { title: "" },
        ],
      }),
      [],
    );
    assert.deepEqual(
      await paint({ decks: [{ ...pair[0], private: true }], titles: "always" }),
      [],
    );
    assert.deepEqual(
      await paint({ decks: [{ ...pair[0], private: null }], titles: "always" }),
      [],
    );
    assert.deepEqual(
      (await paint({ decks: [{ title: "Solo" }] })).map((r) => r.text),
      ["1", "Solo"],
    );
    assert.deepEqual(logs, []);
    console.log(
      "Now playing credits, privacy, deck colors and bounds passed at 720p, 1080p and 4K.",
    );
  },
);
