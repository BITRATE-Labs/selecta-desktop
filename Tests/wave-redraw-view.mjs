// The desk and the real offscreen painter, with a synthetic transport clock.
// Pull one worker frame at a time so a slow test host cannot hide extra paints.
import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { build } from "esbuild";
import { component } from "./component.mjs";

const worker = await build({
  bundle: true,
  write: false,
  format: "esm",
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      import "./src/wave-worker";
      import { Painter } from "./src/wave-painter";
      let callback, tick, when = 0, rows = [];
      self.requestAnimationFrame = f => (callback = f, 1);
      const draw = Painter.prototype.draw;
      Painter.prototype.draw = function (...args) {
        const result = draw.apply(this,args);
        if(result?.painted) rows.push([result.side,result.p]);
        return result;
      };
      const message = self.onmessage;
      self.onmessage = e => {
        const m=e.data;
        if(m.op !== "frame") {
          if(m.op==="tick") {
            tick=m;
            if(m.frame) when=m.frame.when;
          }
          message(e);
          return;
        }
        // Simulate another transport report even for parked decks.
        if(tick) message({data:tick});
        const paint=callback;
        callback=undefined;
        paint?.(when-performance.timeOrigin + m.ms);
        self.postMessage({drawn:rows});
        rows=[];
      };
    `,
  },
});

await component(
  {
    html: `<style>main{display:grid;width:432px;grid-template-columns:minmax(0,1fr) auto}
       main>div{grid-column:1}.deckProgram{grid-column:2;grid-row:1/5}
       .waveSurface{height:56px}canvas{width:100%;height:100%}</style><main></main>`,
    contents: `
      import { createRoot } from "react-dom/client";
      import { flushSync } from "react-dom";
      import { Wave } from "./src/waves";
      import { MonitorPane } from "./src/monitor-pane";
      import { MixContext } from "./src/mix-context";
      import { followMotion, current } from "./src/motion";
      let instance, done, sets=0, writes=0, playing=2, elapsed=0;
      const url=URL.createObjectURL(new Blob([${JSON.stringify(worker.outputFiles[0].text)}],{type:"text/javascript"}));
      window.Worker=class extends Worker {
        constructor(_, options) {
          super(url,options);
          instance=this;
          this.addEventListener("message",({data})=>{ if(data.drawn) done(data.drawn) });
        }
        postMessage(m,transfer) {
          if(m.op==="set") sets++;
          super.postMessage(m,transfer);
        }
      };
      const frame=ms=>new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error("No waveform frame")),3000);
        done=rows=>{clearTimeout(timer);resolve(rows)};
        instance.postMessage({op:"frame",ms});
      });
      const root=createRoot(document.querySelector("main"));
      const songs=Array.from({length:4},(_,i)=>({id:"track-"+i,notes:{
        places:Array.from({length:12},(_,j)=>({at:j*24000,key:"n"+j,name:"Cue "+j}))
      }}));
      const view={markers:true,ruler:true,zoom:16,playhead:50,waveColor:"3band",fitQuiet:true};
      const tags=new Map(songs.map(s=>[s.id,[{at:192000,color:"#aaccff"}]]));
      const decks=songs.map(({id},i)=>({
        id,rev:1,pos:192000,length:48000*320,playing:i<playing,
        loop_in:0,loop_out:0,marks:{grid:0,cue:192000,bpm:120}
      }));
      let fresh=false;
      const render=()=>flushSync(()=>root.render(<MixContext.Provider value={{tags}}>
        {decks.map((d,i)=>{
          const stems=fresh?{id:d.id,rev:1,ready:[],vocals:[[6,9]]}:undefined;
          const props={i,d:{...d},view,song:songs[i],readonly:true,stems};
          return <div key={i}><Wave {...props} stacked/><Wave {...props} overview/></div>;
        })}
        <MonitorPane source="visuals" label="Preview" side="right" paired={false}>
          <canvas width="40" height="24" />
        </MonitorPane>
      </MixContext.Provider>));
      window.watchCursors=()=>{
        const time=Object.getOwnPropertyDescriptor(Animation.prototype,"currentTime");
        Object.defineProperty(Animation.prototype,"currentTime",{
          ...time,
          set(v){
            if(this.effect.target.matches(".overview .needle,.overview .past"))writes++;
            time.set.call(this,v);
          },
        });
      };
      let packet;
      window.__TAURI_INTERNALS__={invoke:async cmd=>{
        if(cmd==="waveform")return new Uint8Array(6*1200).fill(96).buffer;
        if(cmd==="transport_view"){
          const next=packet;
          packet=undefined;
          return next??null;
        }
        throw Error("Unexpected call");
      }};
      window.start=count=>{
        playing=count;
        elapsed=0;
        decks.forEach((d,i)=>d.playing=i<count);
        packet={at:0,levels:{},decks:decks.map((d,i)=>({...d,speed:i<playing?1:0,starts:0,remaining:0}))};
        followMotion(true,!!count);
      };
      window.linked=()=>!!current();
      window.stop=()=>followMotion(false,false);
      window.step=async(vocals)=>{
        fresh=vocals;
        render();
        await frame(elapsed);
        sets=writes=0;
        const draws=[];
        for(let n=1;n<=12;n++) {
          // Keep the fallback distinct from the transport's projected position.
          for(let i=0;i<playing;i++) decks[i].pos+=480;
          document.querySelector(".deckProgram canvas").getContext("2d").fillRect(n,1,1,1);
          render();
          elapsed+=5;
          draws.push(await frame(elapsed));
        }
        return {sets,writes,draws};
      };
      window.draw=async (change,ms=121)=>{
        Object.assign(decks[0],change);
        render();
        return await frame(ms);
      };
      window.zoom=async ()=>{
        view.zoom=32;
        render();
        return await frame(122);
      };
      window.palette=async change=>{
        Object.assign(view,change);
        render();
        return await frame(122);
      };
      window.recolor=async ()=>{
        tags.set(decks[0].id,[{at:192000,color:"#bb88ff"}]);
        render();
        return await frame(123);
      };
      window.frame=frame;
      render();
    `,
  },
  async ({ call, read, until, navigate, logs }) => {
    await call("Emulation.setDeviceMetricsOverride", {
      width: 1024,
      height: 720,
      deviceScaleFactor: 1.5,
      mobile: false,
    });
    await navigate();
    await until(
      'document.querySelectorAll(".wave[data-bins]").length===8 && document.querySelector(".deckProgram")?.clientWidth && document.querySelector(".overview .needle")?.getAnimations().length',
    );
    await read("watchCursors();start(2)");
    await until("linked()");
    for (const fresh of [false, true]) {
      const { sets, writes, draws } = await read("step(" + fresh + ")");
      console.log({ fresh, sets, writes, paints: draws.flat().length });
      for (const [i, rows] of draws.entries()) {
        const position = 192000 + 240 * (i + 1 + (fresh ? 12 : 0));
        assert.deepEqual(
          rows.map(([side, p]) => [side, Math.round(p)]),
          [
            [0, position],
            [1, position],
          ],
        );
      }
      assert.equal(sets, 0);
      assert.equal(writes, 0);
      assert.equal(draws.flat().length, 24);
    }
    await read("stop()");
    const reset = await read("frame(130)");
    assert.deepEqual(reset, [
      [0, 203520],
      [1, 203520],
    ]);
    const cursor =
      'getComputedStyle(document.querySelector(".overview .needle")).transform';
    const before = await read(cursor);
    assert.deepEqual(await read("draw({pos:345600})"), [[0, 345600]]);
    assert.notEqual(await read(cursor), before);
    assert.equal((await read("zoom()")).length, 4);
    assert.equal((await read('palette({barColor:"Gold"})')).length, 4);
    assert.deepEqual(await read('palette({needleColor:"#11aa33"})'), []);
    assert.equal(
      await read(
        '[...document.querySelectorAll(".needle")].filter(el=>el.style.color === "rgb(17, 170, 51)").length',
      ),
      8,
    );
    assert.deepEqual(await read('palette({barColor:"Gold"})'), []);
    assert.deepEqual(await read("draw({loop_in:345600,loop_out:369600})"), [
      [0, 345600],
    ]);
    assert.deepEqual(await read("recolor()"), [[0, 345600]]);
    await read("start(0)");
    await until("linked()");
    const parked = await read("step(true)");
    console.log({
      parked: true,
      sets: parked.sets,
      writes: parked.writes,
      paints: parked.draws.flat().length,
    });
    assert.equal(parked.sets, 0);
    assert.equal(parked.draws.flat().length, 0);
    assert.equal(parked.writes, 0);
    assert.deepEqual(await read("draw({rev:2,pos:12345})"), [[0, 12345]]);
    await read("stop()");
    assert.deepEqual(logs, []);
  },
);
