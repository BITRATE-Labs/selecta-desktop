// Exercise the finished corner mark on two canvases in the same page.
import assert from "node:assert/strict";
import console from "node:console";
import { component } from "./component.mjs";

await component(
  {
    html: "<canvas width=1280 height=720></canvas><canvas width=1280 height=720></canvas>",
    contents: `
    import {cornerMark} from "./src/stage-mark";
    const views = [...document.querySelectorAll("canvas")].map(c=>c.getContext("2d",{willReadFrequently:true}));
    const layout={w:1280,h:720,zones:[]};
    window.paint=(index,t,playing,beat=0)=>{
      const ctx=views[index];
      ctx.reset();
      const calls=[];
      const rect=ctx.roundRect;
      ctx.roundRect=function(x,y,w,h,r){calls.push([x,y,w,h,r]);rect.call(this,x,y,w,h,r)};
      cornerMark(ctx,layout,t,{playing,energy:.65,bass:.75,pulse:beat});
      ctx.roundRect=rect;
      if(!ctx.getTransform().isIdentity || ctx.globalAlpha!==1 || ctx.globalCompositeOperation!=="source-over")throw Error("Stage state leaked");
      const data=ctx.getImageData(1180,620,100,100).data;
      let lit=0;
      for(let i=3;i<data.length;i+=4)if(data[i]>160)lit++;
      return {bars:calls.slice(0,4),lit};
    };
  `,
  },
  async ({ call, read, navigate, until, logs }) => {
    const motion = (value) =>
      call("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value }],
      });
    await motion("no-preference");
    await navigate();
    await until("!!window.paint");
    const idle = await read("paint(0,0,false)");
    assert.deepEqual(
      idle.bars.map((b) => b[3]),
      [12, 21, 15, 23],
    );
    assert.ok(idle.lit > 400);
    assert.deepEqual(await read("paint(0,18000,false)"), idle);
    const pulse = await read(
      "Array.from({length:90},(_,i)=>paint(0,18000+i*16,true,i%22<3?1:0))",
    );
    assert.ok(Math.max(...pulse.map((f) => f.lit)) > idle.lit * 1.4);
    for (let i = 0; i < 4; i++) {
      const heights = pulse.slice(36).map((f) => f.bars[i][3]);
      assert.ok(Math.max(...heights) - Math.min(...heights) > 3);
    }
    for (const f of pulse)
      for (const [x, y, w, h, r] of f.bars) {
        assert.ok([4, 11, 18, 25].includes(x));
        assert.deepEqual([y + h / 2, w, r], [12, 4, 0.85]);
      }
    assert.deepEqual(
      await read("paint(1,19440,false)"),
      idle,
      "the live canvas has its own pulse",
    );
    await motion("reduce");
    await until('matchMedia("(prefers-reduced-motion: reduce)").matches');
    assert.deepEqual(await read("paint(0,19456,true,1)"), idle);
    await motion("no-preference");
    await until('!matchMedia("(prefers-reduced-motion: reduce)").matches');
    assert.notDeepEqual(await read("paint(0,19472,true,1)"), idle);
    await read("for(let i=1;i<=120;i++)paint(0,19472+16*i,false)");
    const settled = await read("paint(0,21408,false)");
    assert.equal(settled.lit, idle.lit);
    assert.deepEqual(logs, []);
    console.log(
      "Stage mark pulses, settles and respects reduced motion on independent canvases.",
    );
  },
);
