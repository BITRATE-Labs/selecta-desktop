// Exercise the real recorder and IndexedDB against a deterministic worklet.
// Outputs 0 and 1 deliberately differ from the clean stereo master at index 2.
import { build } from "esbuild";
import console from "node:console";
import { browser, serve } from "./cdp.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
const dir = mkdtempSync(join(tmpdir(), "selecta-record-"));
writeFileSync(
  join(dir, "index.html"),
  '<div id="root"></div><script type="module" src="/test.js"></script>',
);
await build({
  stdin: {
    resolveDir: import.meta.dirname,
    contents: `
    import {hearRecording} from "./src/record-monitor";
    registerProcessor("source",class extends AudioWorkletProcessor {
      constructor(){
        super();
        this.port.onmessage=({data})=>{
          if(data.type==="monitor") this.monitor=data.ticket ? data : null;
          if(data.type==="idle") this.idle=data.idle;
        };
      }
      process(inputs,outputs){
        outputs[0].forEach(c=>c.fill(0));
        outputs[1].forEach(c=>c.fill(0.75));
        outputs[2][0].fill(this.idle?0:0.25);
        outputs[2][1].fill(this.idle?0:-0.5);
        if(this.monitor) {
          const {ticket,phones}=this.monitor;
          if(!hearRecording(inputs[0],outputs,phones,1)) {
            this.port.postMessage({type:"monitor-stop",ticket});
            this.monitor=null;
          } else if(!this.monitor.heard && inputs[0][0]?.[32]>0.2) {
            this.monitor.heard=true;
            this.port.postMessage({type:"heard",phones,levels:outputs.map(o=>o[1][32])});
          }
        }
        return true;
      }
    });`,
  },
  bundle: true,
  outfile: join(dir, "source.js"),
});
await build({
  entryPoints: [join(import.meta.dirname, "src/record-worklet.ts")],
  bundle: true,
  outfile: join(dir, "rec.js"),
});
await build({
  stdin: {
    contents: `
 import {createRoot} from "react-dom/client";
 import {installRecorder} from "./src/recorder";
 const ctx=new AudioContext();
 await ctx.audioWorklet.addModule("/source.js");
 const node=new AudioWorkletNode(ctx,"source",{numberOfInputs:1,numberOfOutputs:3,outputChannelCount:[2,2,2]});
 const mute=ctx.createGain();
 mute.gain.value=0;
 node.connect(mute).connect(ctx.destination);
 const routes={};
 window.route=phones=>routes.onMonitorChange(phones);
 window.idle=idle=>node.port.postMessage({type:"idle",idle});
 window.heard=[];
 node.port.onmessage=({data})=>{if(data.type==="heard")heard.push(data.levels);};
 installRecorder(ctx,node,async()=>{},routes);
 createRoot(document.querySelector("#root")).render(<window.selectaRecorder/>);
`,
    loader: "tsx",
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  format: "esm",
  jsx: "automatic",
  outfile: join(dir, "test.js"),
  plugins: [
    {
      name: "worklet",
      setup(b) {
        b.onResolve({ filter: /record-worklet\.ts\?/ }, () => ({
          path: "url",
          namespace: "url",
        }));
        b.onLoad({ filter: /.*/, namespace: "url" }, () => ({
          contents: 'export default "/rec.js"',
        }));
      },
    },
  ],
});
const server = await serve(dir);
const app = await browser(join(dir, "profile"), dir);
const { call, evaluate } = app.page;
const wait = async (expr) => {
  for (let i = 0; i < 100; ++i) {
    if (await evaluate(expr)) return;
    await delay(60);
  }
  throw Error(
    expr +
      " timed out " +
      (await evaluate("document.body.innerText")) +
      JSON.stringify(app.logs),
  );
};
const press = async (id) => {
  const button = `document.querySelector('[data-id="${id}"]')`;
  await wait(`!!${button} && !${button}.disabled`);
  await evaluate(button + ".click()");
};
try {
  await call("Page.navigate", {
    url: "http://127.0.0.1:" + server.address().port,
  });
  await press("web-record");
  await wait("document.body.textContent.includes('Stop 0:01')");
  await press("web-flag");
  await delay(350);
  await press("web-record");
  await wait("!!document.querySelector('[data-id=web-takes]')");
  await call("Page.reload");
  await delay(300);
  await press("web-takes");
  await wait("document.querySelector('audio')?.duration>1");
  const samples =
    await evaluate(`(async()=>{const wav=await (await fetch(document.querySelector("a").href)).arrayBuffer();
 const data=new DataView(wav);for(let i=44;i<wav.byteLength;i+=4){if(data.getInt16(i,true)!==8192||data.getInt16(i+2,true)!==-16384)return -1;}
 return (wav.byteLength-44)/4;})()`);
  assert.ok(samples > 65536, samples);
  const player = "document.querySelector('audio')";
  const destination =
    "document.querySelector('[data-id=record-output]').textContent";
  await wait(destination + ".includes('main output')");
  await evaluate(`idle(true);${player}.play()`);
  await wait("heard.length===1");
  assert.deepEqual(await evaluate("heard[0]"), [-0.5, 0.75, 0]);
  await evaluate("idle(false)");
  await wait(player + ".paused && !!document.querySelector('[role=alert]')");
  await evaluate("route(true)");
  await wait(destination + ".includes('headphones')");
  await evaluate(player + ".play()");
  await wait("heard.length===2");
  assert.deepEqual(await evaluate("heard[1]"), [0, 0.25, -0.5]);
  await evaluate("route(true)");
  await wait(player + ".paused");
  await evaluate("route(false)");
  await wait(destination + ".includes('main output')");
  assert.equal(await evaluate(player + ".paused"), true);
  assert.equal(await evaluate("heard.length"), 2);
  await evaluate("document.querySelector('dialog div button').click()");
  await wait("document.querySelector('audio').currentTime>1");
  await evaluate("document.querySelector('dialog header button').click()");
  await press("web-record");
  await wait("document.body.textContent.includes('Stop 0:01')");
  // Simulate an interrupted tab. Only committed chunks can be recovered.
  await wait(`new Promise(resolve=>{
    const req=indexedDB.open("selecta-recordings");
    req.onsuccess=()=>{
      const read=req.result.transaction("takes").objectStore("takes").getAll();
      read.onsuccess=()=>{req.result.close();resolve(read.result.some(t=>!t.complete));};
    };
  })`);
  await call("Page.reload");
  await delay(300);
  await press("web-takes");
  await wait(
    "document.querySelector('dialog option')?.textContent.includes('Incomplete') && document.querySelector('audio')?.duration>1",
  );
  await evaluate(
    "window.confirm=()=>true;document.querySelector('dialog > button').click()",
  );
  await wait(
    "document.querySelectorAll('dialog option').length===1 && !!document.querySelector('dialog div button')",
  );
  console.log(
    "Recorder verified",
    samples,
    "clean master frames, isolated previews, output changes, reload, flag seek, interrupted recording recovery and delete",
  );
} finally {
  app.close();
  server.close();
}
