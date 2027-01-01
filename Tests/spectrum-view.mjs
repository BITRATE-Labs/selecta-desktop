// Drive both Master plots from one synthetic bus, without a desk or audio device.
import assert from "node:assert/strict";
import console from "node:console";
import { component } from "./component.mjs";

await component(
  {
    html: "<main></main>",
    contents: `
      import { Profiler } from "react";
      import { createRoot, flushSync } from "react-dom/profiling";
      import { Spectrum } from "./src/sound-curve";
      const root=createRoot(document.querySelector("main"));
      const later=window.setTimeout.bind(window);
      const clear=window.clearTimeout.bind(window);
      const reads=new Map(), frames=new Map();
      let ticket=-1, time=performance.now(), sample;
      Object.defineProperty(performance,"now",{value:()=>time});
      window.setTimeout=(fn,ms,...args)=>{
        if(ms!==60)return later(fn,ms,...args);
        reads.set(--ticket,fn);
        return ticket;
      };
      window.clearTimeout=id=>reads.delete(id)||clear(id);
      window.requestAnimationFrame=fn=>{frames.set(--ticket,fn);return ticket};
      window.cancelAnimationFrame=id=>frames.delete(id);
      window.commits=0;
      window.requests=0;
      window.__TAURI_INTERNALS__={invoke:async(_,{req})=>{
        if(req.cmd!=="spectrum" || req.phones || req.speakers)throw Error("Wrong bus");
        requests++;
        if(!sample)throw Error("Unavailable");
        return structuredClone(sample);
      }};
      const levels=peak=>({peak,rms:peak-4,bands:Array.from({length:30},(_,i)=>peak-24+i/10)});
      window.show=(count,boost=2)=>{
        const view={board:{output:{upward:boost!==null}},levels:{boost,compression:1,limiting:0.5}};
        flushSync(()=>root.render(<Profiler id="plots" onRender={()=>commits++}>
          {count>0 && <Spectrum view={view} bus="master" compact />}
          {count>1 && <Spectrum view={view} bus="master" />}
        </Profiler>));
      };
      window.next=async peak=>{
        sample=peak===null ? null : levels(peak);
        const [[id,fn]] = reads;
        reads.delete(id);
        await fn();
        await new Promise(done=>later(done,0));
      };
      window.paint=(count=150)=>{
        while(frames.size && count-->0) {
          const list=[...frames.values()];
          frames.clear();
          time+=16;
          list.forEach(fn=>fn(time));
        }
      };
      window.pending=()=>[reads.size,frames.size];
      window.paths=()=>[...document.querySelectorAll("figure")].map(el=>
        [...el.querySelectorAll("path")].map(p=>p.getAttribute("d")));
      window.labels=()=>[...document.querySelectorAll("output")].map(o=>o.textContent);
      window.hot=()=>document.querySelectorAll("output.bad").length;
      window.writes=0;
      new MutationObserver(rows=>writes+=rows.length).observe(document.querySelector("main"),
        {subtree:true,attributes:true,attributeFilter:["d"]});
      sample=levels(0);
      show(2);
    `,
  },
  async ({ read, until, navigate, logs }) => {
    await navigate();
    await until("window.pending?.()[0]===1 && labels()[0]==='0.0'");
    assert.equal(await read("requests"), 1);
    assert.ok(await read("commits>0"), "Profiler recorded the mount");
    await read("paint()");
    const [a, b] = await read("paths()");
    assert.deepEqual(a, b);
    assert.equal(a.length, 4);
    assert.ok(a.every((path) => path.split(" Q").length === 31));
    assert.deepEqual(await read("pending()"), [1, 0]);
    await read("commits=writes=0");
    let writes = 0;
    for (let n = 1; n <= 20; n++) {
      await read(`next(${n / 10})`);
      await until(`labels()[0]==="${(n / 10).toFixed(1)}"`);
      await read("paint(4)");
      const painted = await read("writes");
      assert.ok(painted > writes, "each moving sample repaints the graph");
      writes = painted;
    }
    assert.deepEqual(await read("[commits,requests]"), [0, 21]);
    assert.deepEqual(await read("labels()"), ["2.0", "-2.0", "2.0"]);
    assert.equal(await read("hot()"), 2);
    const hints = Array.from(
      { length: 30 },
      (_, i) =>
        Math.round(20 * 2 ** ((i + 0.5) / 3)) +
        " Hz · " +
        (-22 + i / 10).toFixed(1) +
        " dBFS",
    );
    assert.deepEqual(
      await read(
        '[...document.querySelectorAll("i")].map(el=>el.dataset.hint)',
      ),
      [...hints, ...hints],
    );
    const before = await read("paint();paths()[0]");
    await read("show(2,1)");
    await read("next(2)");
    await read("paint()");
    const [changed, same] = await read("paths()");
    assert.deepEqual(changed, same);
    assert.deepEqual(changed.slice(0, 3), before.slice(0, 3));
    assert.notEqual(changed[3], before[3]);
    // The level before a cut is above the result, before a lift below it, and
    // both stay on the graph.
    const [, result, cut, lift] = changed.map((path) =>
      path.match(/-?[\d.]+/g).map(Number),
    );
    const heights = (list) => list.filter((_, i) => i % 2);
    for (const list of [cut, lift])
      assert.ok(heights(list).every((y) => y >= 0 && y <= 100));
    assert.ok(heights(cut).every((y, i) => y <= heights(result)[i]));
    assert.ok(heights(lift).every((y, i) => y >= heights(result)[i]));
    await read("commits=writes=0");
    for (let n = 0; n < 5; n++) await read("next(2).then(()=>paint())");
    assert.deepEqual(await read("[commits,writes,requests]"), [0, 0, 27]);
    await read("show(2,null)");
    assert.deepEqual(await read("paths()[0]"), before.slice(0, 2));
    await read("next(2).then(()=>paint())");
    await read("show(2,1)");
    await read("next(2).then(()=>paint())");
    assert.deepEqual(await read("paths()"), [changed, changed]);
    assert.deepEqual(await read("labels()"), ["2.0", "-2.0", "2.0"]);
    await read("next(0.04)");
    assert.equal(await read("labels()[0]"), "0.0");
    assert.equal(await read("hot()"), 2);
    await read("next(0)");
    assert.equal(await read("hot()"), 0);
    await read("next(null)");
    await until("labels().every(s=>s==='−∞')");
    assert.equal(await read("hot()"), 0);
    assert.ok(
      await read(
        '[...document.querySelectorAll("i")].every(el=>el.dataset.hint.endsWith("−∞ dBFS"))',
      ),
    );
    await read("show(1)");
    await read("next(-3)");
    await until("labels()[0]==='-3.0'");
    await read("show(0)");
    assert.deepEqual(await read("pending()"), [0, 0]);
    assert.deepEqual(logs, []);
    console.log(
      "Both Master plots followed 20 replies without React commits, and wrote no paths at rest.",
    );
  },
);
