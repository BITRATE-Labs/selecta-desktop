// Who draws the visuals: the controls under OBS in Visuals, and Program as the
// very picture that is sent. With a fake desk and headless Edge, no graphics
// card. Run `npm run build` first.
// Usage: node Tests/visual-outputs.mjs [png folder]
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { visualDesk } from "./visuals-harness.mjs";
const layout = JSON.stringify({
  ...{ name: "shaders", size: [1280, 720] },
  zones: [{ id: "show", content: "shader", rect: [0, 0, 1280, 720], inset: 0 }],
});
// Program was taken, and the desk writes numbered pictures to memory it shares
// with the window: bars, on nothing. It answers a choice as the real one does.
function previews(window) {
  const bridge = new window.EventTarget();
  (window.chrome ??= {}).webview = bridge;
  const width = 960,
    height = 540,
    size = width * height * 4;
  const fresh = () => new Uint32Array(new ArrayBuffer(16 + 2 * size), 0, 4);
  let head = fresh(),
    looked = 0,
    paused = false;
  const names = new WeakMap();
  window.released = [];
  bridge.releaseBuffer = (buffer) => {
    window.released.push(names.get(buffer));
    // Detach it, so use of an old view fails on the next read.
    window.structuredClone(buffer, { transfer: [buffer] });
  };
  function share(venue, header) {
    const buffer = header.buffer;
    names.set(buffer, venue);
    bridge.dispatchEvent(
      Object.assign(new window.Event("sharedbufferreceived"), {
        additionalData: venue,
        getBuffer: () => buffer,
      }),
    );
  }
  const bars = new Uint8Array(width * 4);
  for (let x = 0; x < width; x++) {
    const i = x * 4,
      k = ((x / width) * 7) | 0;
    bars[i] = k & 1 ? 230 : 40;
    bars[i + 1] = k & 2 ? 200 : 60;
    bars[i + 2] = k & 4 ? 240 : 90;
    bars[i + 3] = 255;
  }
  function write() {
    const n = ++window.pictures;
    const p = new Uint8Array(head.buffer, 16 + (n % 2) * size, size);
    for (let y = 0; y < height; y++)
      if (y > height * 0.2 && y < height * 0.8) p.set(bars, y * width * 4);
    head[1] = width;
    head[2] = height;
    head[0] = n;
  }
  window.setInterval(() => {
    if (!paused && window.performance.now() - looked <= 1000) write();
  }, 33);
  window.replacePreview = () => {
    paused = true;
    share("orbit", fresh());
    share("simple", head);
    head = fresh();
    share("simple", head);
    share("orbit", fresh());
    share("simple", head);
  };
  window.resumePreview = () => {
    paused = false;
  };
  return ({ venue, first }) => {
    window.lastVenue = venue;
    looked = window.performance.now();
    if (first) {
      window.firsts = (window.firsts ?? 0) + 1;
      share(venue, head);
    }
  };
}

const desk = `(()=>{
  const inside=window.__TAURI_INTERNALS__,ask=inside.invoke;
  window.pictures=0; window.asked=[]; window.drawn=0;
  const look=(${previews.toString()})(window);
  const draw=CanvasRenderingContext2D.prototype.putImageData;
  const frames=new WeakSet();
  window.views=0;
  CanvasRenderingContext2D.prototype.putImageData=function(...a){
    if(this.canvas.classList?.contains("sentPicture")){
      window.drawn++;
      if(!frames.has(a[0])){frames.add(a[0]);window.views++;}
    }
    return draw.apply(this,a);
  };
  inside.invoke=async(cmd,a)=>{
    if(cmd==="stage_shown"){
      look(a);
      return JSON.stringify({onScreen:{scene:"lens",next:"ink"}});
    }
    if(a?.req?.cmd==="broadcast"&&a.req.action==="status"&&window.testStream){
      return window.testStream;
    }
    if(a?.req?.cmd==="obs_control"&&a.req.action!=="watch"){
      if(a.req.action==="startup")return {stage:false,sound:false};
      window.asked.push(a.req);
      if(window.refuses)throw window.refuses;
      if(a.req.action==="output"){const {way,rate,transparent,always}=a.req;
        window.output={...window.output,note:null,...way&&{way},...rate&&{rate},...transparent!==undefined&&{transparent},...always!==undefined&&{always:always?[a.req.venue]:[]}};}
      return null;
    }
    const said=await ask(cmd,a);
    if(a?.req?.cmd==="visuals"&&a.req.action==="list")
      said.shows={simple:{revision:3,fadeMs:0,layout:${layout}}};
    return said;
  };
})()`;
const sender = {
  ...{ venue: "simple", name: "Selecta", size: [1280, 720], rate: 30 },
  ...{ sending: true, fault: null, frames: 1 },
};
const out = {
  ...{ way: "spout", plugin: true, rate: 30, transparent: false },
  ...{ always: [], note: null, senders: [sender] },
};
const page = { ...out, way: "page", senders: [] };
const suite = await visualDesk({
  name: "outputs",
  folder: process.argv[2],
  source: desk,
  attempts: 250,
  interval: 40,
});
try {
  const { e, shot, until, ok, same } = suite;
  await suite.open(1440, 900);
  const panel = `document.querySelector("[data-id=outputs]")`;
  const set = async (output, status, test) => {
    await e(
      `void(window.output=${JSON.stringify(output)},window.visuals=${JSON.stringify(status)},window.obs.added=${status.text.startsWith("Not in") ? "[]" : '["simple"]'})`,
    );
    await until(test);
    await delay(150);
  };
  const look = () =>
    e(`(()=>{const p=${panel};return {
      lines:[...p.querySelectorAll(".obsRow,label,p")].map(x=>[...x.childNodes].filter(n=>n.nodeType===3||!n.matches("div,select,input,button")).map(n=>n.textContent).join(" ").trim()),
      buttons:[...p.querySelectorAll("button")].map(b=>(b.ariaPressed==="true"?"*":"")+b.textContent),
      wide:p.closest(".vjObs").scrollWidth>p.closest(".vjObs").clientWidth}})()`);
  const press = async (words) => {
    await e("void(window.asked=[])");
    await e(
      `[...${panel}.querySelectorAll("button")].find(b=>b.textContent===${JSON.stringify(words)}).click()`,
    );
    await until("window.asked.length>0");
    return (await e("window.asked"))[0];
  };
  const ready = (text) => ({ state: "ready", serious: false, text });
  const live = { state: "on-air", serious: false, text: "" };

  const added = {
    ...{ state: "connected", collection: "Rehearsal", port: 4455 },
    ...{ typed: false, trouble: null, added: ["simple"] },
  };
  await e(`void(window.obs=${JSON.stringify(added)})`);
  await e(
    `void(window.output=${JSON.stringify(out)},window.visuals=${JSON.stringify(live)},document.querySelector('[data-id="visuals"]').click())`,
  );
  await until(`!!document.querySelector("[data-agent='visuals.obs']")`);
  await e(`document.querySelector("[data-agent='visuals.obs']").click()`);
  await until(`!!${panel}`);

  // One picture: what is sent is what Program shows, and no page draws it too.
  await until(`document.querySelector(".sentPicture")?.dataset.shown==="true"`);
  same(
    await e(
      `[document.querySelectorAll("iframe[aria-label='Program output']").length,window.lastVenue,document.querySelector(".sentPicture").width]`,
    ),
    [0, "simple", 960],
  );
  const from = await e("window.drawn");
  await delay(1000);
  const rate = (await e("window.drawn")) - from;
  ok(rate >= 10 && rate <= 33, `${rate} pictures a second`);
  same(await e("window.views<=2"), true, "reuse the two native frame slots");
  // Its colours are right, and the tiles know what the page draws.
  same(
    await e(`(()=>{const c=document.querySelector(".sentPicture"),g=new OffscreenCanvas(960,540).getContext("2d");
      g.drawImage(c,0,0);return [70,200].flatMap(x=>[...g.getImageData(x,270,1,1).data])})()`),
    [40, 60, 90, 255, 230, 60, 90, 255],
  );
  same(
    await e(
      `[...document.querySelectorAll(".vjTile")].flatMap(t=>/On screen|Next/.exec(t.textContent)??[])`,
    ),
    ["Next", "On screen"],
  );
  same(await look(), {
    lines: [
      "Output",
      "Sender Selecta · Sending",
      "Frame rate",
      "Always send",
      "Clear background",
    ],
    buttons: ["*Spout", "Web page"],
    wide: false,
  });
  await shot("output-1-spout-live");
  await e("window.replacePreview()");
  same(
    await e("window.released"),
    ["simple", "orbit"],
    "release only replaced buffers in their own venue",
  );
  await until('document.querySelector(".sentPicture").dataset.shown==="false"');
  same(
    await e(
      'document.querySelector(".sentPicture").getContext("2d").getImageData(70,270,1,1).data[3]',
    ),
    0,
    "no picture left from the previous sender",
  );
  await e("window.resumePreview()");
  await until('document.querySelector(".sentPicture").dataset.shown==="true"');
  same(
    await e(
      'document.querySelector(".sentPicture").getContext("2d").getImageData(70,270,1,1).data[3]',
    ),
    255,
    "fresh pictures appear in the same monitor",
  );
  // The background can be clear, and the monitor shows that.
  await e(`${panel}.querySelector("[data-id=output-clear]").click()`);
  await until(`window.asked.at(-1)?.transparent===true`);

  // The choice refused, in the words of the desk.
  await e(`void(window.refuses="OBS is live. Switch when it is off.")`);
  same(await press("Web page"), {
    ...{ cmd: "obs_control", action: "output", venue: "simple", way: "page" },
  });
  await until(
    `document.querySelector(".obsConnect [role=alert]")?.textContent.includes("OBS is live")`,
  );
  await shot("output-2-refused-live");
  await e("void(window.refuses=undefined)");
  await press("Web page");
  await until(
    `${panel}.querySelector("[aria-pressed=true]").textContent==="Web page"`,
  );

  // OBS draws the web page then, and Program is a second drawing of it.
  await set(
    page,
    ready("Another scene is live in OBS."),
    `!!document.querySelector("iframe[aria-label='Program output']")&&!document.querySelector(".sentPicture")`,
  );
  same((await look()).buttons, ["Spout", "*Web page"]);
  await shot("output-3-web-page");
  await set(
    { ...page, plugin: false },
    ready("Not in OBS yet. Press Add to OBS."),
    `${panel}.textContent.includes("no Spout plugin")`,
  );
  same((await look()).buttons, ["Spout", "*Web page", "Get plugin"]);
  await shot("output-4-no-plugin");
  same((await press("Get plugin")).action, "plugin");

  await set(
    { ...page, note: "card" },
    { state: "in-obs", serious: false, text: "" },
    `${panel}.textContent.includes("another graphics card")`,
  );
  await shot("output-5-other-card");
  await set(
    { ...page, note: "stopped" },
    live,
    `${panel}.textContent.includes("Spout stopped")`,
  );
  await shot("output-6-web-page-took-over");
  const fault = "The page stopped";
  await set(
    { ...out, senders: [{ ...sender, sending: false, fault }] },
    {
      ...{ state: "not-showing", kind: "sender", serious: true },
      ...{
        text: "Selecta is not sending the picture",
        do: "Use the web page",
      },
    },
    `${panel}.textContent.includes("Not sending")`,
  );
  same((await look()).lines[2], fault);
  await shot("output-7-not-sending");
  // Nobody takes it, until the DJ says that something other than OBS does.
  await set(
    { ...out, senders: [] },
    ready("Not in OBS yet. Press Add to OBS."),
    `${panel}.textContent.includes("SenderOff")`,
  );
  await until(`!document.querySelector(".sentPicture")`);
  await e("void(window.asked=[])");
  await e(`${panel}.querySelector("[data-id=output-always]").click()`);
  await until(`${panel}.querySelector("[data-id=output-always]").checked`);
  same(await e("window.asked[0]"), {
    ...{ cmd: "obs_control", action: "output", venue: "simple", always: true },
  });
  await shot("output-9-always");
  // It stays when OBS goes back to the web page, and can still be turned off.
  await set(
    { ...out, way: "page", always: ["simple"], note: "stopped" },
    live,
    `${panel}.textContent.includes("Spout stopped")`,
  );
  same(
    (await look()).lines.filter((l) => /Frame|Always|Sender/.test(l)),
    ["Frame rate", "Sender Selecta · Sending", "Always send"],
  );
  // For Resolume and others, OBS need not be there.
  await e(
    `void(window.obs={state:"waiting",collection:null,port:4455,typed:false,trouble:null,added:[]})`,
  );
  await set(
    out,
    ready("Sending to Spout. OBS is not connected."),
    `document.querySelector(".obsConnect").textContent.includes("Waiting for OBS")&&!${panel}.textContent.includes("Not sending")`,
  );
  same((await look()).buttons, ["*Spout", "Web page"]);
  await shot("output-8-without-obs");
  same(await e("window.firsts"), 1, "one memory for all of it");
  // Reattach to a native stream without OBS. Only the matching venue can
  // reuse the outgoing buffer, and ending the stream restores the web view.
  await suite.call("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.testStream={profile:{id:1,name:"Rehearsal",venue:"simple",kbps:3000},transport:{state:"live",kbps:3000,audio_kbps:320,live_ms:5000}};`,
  });
  await e("location.reload()");
  await until(
    "!!window.testStream && !!document.querySelector('[data-id=visuals]')",
  );
  await e(
    `void(window.output=${JSON.stringify(page)},window.visuals=${JSON.stringify(live)},document.querySelector('[data-id=visuals]').click())`,
  );
  const nativePicture =
    'document.querySelector(".sentPicture")?.dataset.shown==="true"';
  const pagePicture = `!!document.querySelector("iframe[aria-label='Program output']")`;
  await suite.expect(nativePicture);
  same(await e(pagePicture), false, "no second render for a direct stream");
  await e('window.testStream.profile.venue="orbit"');
  await suite.expect(pagePicture);
  await e('window.testStream.profile.venue="simple"');
  await suite.expect(nativePicture);
  await e('window.testStream.transport.state="stopped"');
  await suite.expect(pagePicture);
  suite.finish();
} finally {
  suite.close();
}
