// The webcam in the real app window: WebView2's permission hook, the raw
// picture command, a minimised window and a closed app. It starts its own
// isolated copy with a made-up camera, and stops only that copy.
// Usage: node Tests/webcam-window.mjs <selecta-desktop.exe> <camera.mjpeg>
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { browser } from "../web/cdp.mjs";

const exe = resolve(process.argv[2]);
const temp = mkdtempSync(join(tmpdir(), "selecta-webcam-"));
const app = spawn(exe, ["--lab", join(temp, "one"), "look"], {
  stdio: "ignore",
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
      "--remote-debugging-port=0",
      "--use-fake-device-for-media-stream",
      "--use-file-for-fake-video-capture=" + resolve(process.argv[3]),
    ].join(" "),
  },
});
const stop = () => app.exitCode === null && app.kill();
process.once("exit", stop);
process.argv[2] = temp;
let viewer,
  checks = 0;
const ok = (value, what) => (checks++, assert.ok(value, what));
try {
  const { call, socket } = await import("./lab-webview.mjs");
  // Never go on unless this WebView2 really has the made-up camera.
  const started = execFileSync(
    "powershell",
    [
      "-NoProfile",
      "-Command",
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid} and Name='msedgewebview2.exe'" | % CommandLine`,
    ],
    { encoding: "utf8" },
  );
  assert.match(started, /--use-fake-device-for-media-stream/);

  const e = async (expression) => {
    const { result, exceptionDetails } = await call("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) throw Error(JSON.stringify(exceptionDetails));
    return result.value;
  };
  const until = async (what, test, ms = 60000) => {
    const began = Date.now();
    while (Date.now() - began < ms) {
      if (await test()) return Date.now() - began;
      await delay(50);
    }
    const { data } = await call("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(temp, "timeout.png"), Buffer.from(data, "base64"));
    throw Error(`Timed out: ${what}. See ${temp}`);
  };
  const click = async (find) => {
    let at;
    await until("click " + find, async () => {
      at = await e(
        `(()=>{const b=${find};if(!b||b.disabled)return;b.scrollIntoView({block:"center"});const r=b.getBoundingClientRect();return r.width&&[r.x+r.width/2,r.y+r.height/2]})()`,
      );
      return at;
    });
    const [x, y] = at;
    // A lab window blocks real input, so nobody's stray click lands in it.
    // Let these two events through, and only these.
    await e(`(()=>{const p=Event.prototype;window.held=[p.stopImmediatePropagation,p.preventDefault];
      p.stopImmediatePropagation=p.preventDefault=function(){}})()`);
    for (const type of ["mousePressed", "mouseReleased"])
      await call("Input.dispatchMouseEvent", {
        ...{ type, x, y, button: "left", clickCount: 1 },
      });
    await e(
      `[Event.prototype.stopImmediatePropagation,Event.prototype.preventDefault]=window.held;0`,
    );
  };
  const button = (text, inside = "") =>
    `[...document.querySelectorAll(${JSON.stringify(inside + " button")})].find(b=>b.textContent.trim()===${JSON.stringify(text)}&&b.getClientRects().length)`;
  const invoke = (cmd, args) =>
    e(
      `window.__TAURI_INTERNALS__.invoke(${JSON.stringify(cmd)},${args}).then(v=>({v}),e=>({e:String(e)}))`,
    );
  const desk = async (req) => {
    const { v, e: error } = await invoke(
      "request",
      JSON.stringify({ req: { cmd: "camera", ...req } }),
    );
    if (error) throw Error(error);
    return v;
  };
  const status = () =>
    e(`document.querySelector(".cameraFields [role=status]")?.textContent`);

  await until("the window", () =>
    e(`!!document.querySelector('[data-agent="visuals.open"]')`),
  );
  // A script in the window gets nothing: not by itself, and not after it
  // opened the gate, which no click stands behind.
  const script = `navigator.mediaDevices.getUserMedia({video:true}).then(s=>(s.getTracks().forEach(t=>t.stop()),"opened"),e=>e.name)`;
  assert.equal(await e(script), "NotAllowedError");
  await desk({ action: "open" });
  assert.equal(await e(script), "NotAllowedError");
  const jpeg = "new Uint8Array([255,216,255,224,1,2,3])";
  ok(!(await invoke("camera_frame", jpeg)).e, "the raw command takes a JPEG");
  await desk({ action: "close" });
  ok(/off/.test((await invoke("camera_frame", jpeg)).e), "closed is closed");
  checks += 2;

  await click(`document.querySelector('[data-agent="visuals.open"]')`);
  await click(`document.querySelector('[data-agent="visuals.layout"]')`);
  await click(button("Webcam", ".layerTools"));
  const opened = await until(
    "the camera",
    async () => (await status()) === "Camera on",
  );
  console.log(`Webcam click to camera on: ${opened} ms`);
  checks++;
  const { v: stage } = await invoke(
    "request",
    `{req:{cmd:"stage",enable:true}}`,
  );
  const { url } = stage;
  // A busy PC can miss the browser's start limit once.
  const watch = (profile) =>
    browser(join(temp, profile), temp, ["--disable-gpu"]);
  viewer = await watch("obs-profile").catch(() => watch("obs-profile-2"));
  const { page } = viewer;
  await page.call("Page.navigate", {
    url: url.split("?")[0] + "?live=simple",
  });
  await until("the page", () =>
    page.evaluate(
      `location.protocol==="http:"&&document.readyState==="complete"`,
    ),
  );
  // Pictures as they arrive at the page in OBS.
  const counted = `(async()=>{const r=await fetch("camera");if(!r.ok)return -r.status;
    const s=r.body.getReader();let n=0,held=[];const end=performance.now()+3000;
    while(performance.now()<end){const {done,value}=await s.read();if(done)break;
      for(let i=0;i+2<value.length;i++)if(value[i]===255&&value[i+1]===216&&value[i+2]===255)n++;}
    s.cancel();return n/3})()`;
  assert.equal(await page.evaluate(counted), -404);
  checks++;
  await click(`document.querySelector('[data-agent="visuals.switch"]')`);
  await click(`document.querySelector(".vjTake")`);
  await until(
    "the camera in OBS",
    async () => (await page.evaluate(counted)) > 1,
  );
  const normal = await page.evaluate(counted);
  await invoke("caption", `{action:"minimize"}`);
  await delay(1000);
  const state = await e(`document.visibilityState`);
  ok(
    (await invoke("caption", `{action:"minimized"}`)).v,
    "Windows really minimised it",
  );
  const small = await page.evaluate(counted);
  console.log(
    `Pictures a second in OBS: ${normal.toFixed(1)}, minimised (${state}) ${small.toFixed(1)}`,
  );
  ok(small > 3, "a minimised window keeps sending");
  await page.shot("obs");
  // The app goes away with the camera on.
  const bright = `(()=>{const c=document.querySelector("canvas"),o=new OffscreenCanvas(16,9).getContext("2d");
    const k=c.width/1280;o.drawImage(c,909*k,36*k,320*k,180*k,0,0,16,9);return [...o.getImageData(0,0,16,9).data].join()})()`;
  await page.evaluate(bright);
  socket.close();
  stop();
  const gone = await until(
    "the stream to end",
    async () =>
      (await page.evaluate(`fetch("camera").then(()=>false,()=>true)`)) ===
      true,
  );
  await delay(1500);
  await page.shot("obs-closed");
  console.log(`App closed: the feed ended in ${gone} ms`);
  console.log(`Real window passed, ${checks} checks. Pictures in ${temp}`);
} finally {
  viewer?.close();
  stop();
}
process.exit();
