// Connect only to the WebView2 instance under this isolated lab profile.
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
const root = resolve(process.argv[2]);
const data = join(root, "one", "WebView");
const samples = {
  library: ["Alpha.wav"],
  append: ["C.wav", "notes.txt", "β.wav"],
  inside: ["Delta.wav", "β.wav"],
  deck: ["broken.wav", "Echo.wav", "C.wav"],
  protected: ["Fox.wav"],
  wave: ["Golf.wav"],
  linked: ["Delta.wav", "β.wav"],
  unsupported: ["notes.txt", "broken.wav"],
};
const until = Date.now() + 50000;
async function connect() {
  while (Date.now() < until) {
    await delay(100);
    try {
      const profile = (await readdir(data, { recursive: true })).find((f) =>
        f.endsWith("DevToolsActivePort"),
      );
      if (!profile) continue;
      const port = parseInt(await readFile(join(data, profile), "utf8"), 10);
      const pages = await (
        await fetch("http://127.0.0.1:" + port + "/json/list")
      ).json();
      const page = pages.find(
        (p) =>
          p.type === "page" && /^https?:\/\/tauri\.localhost\//.test(p.url),
      );
      if (!page) continue;
      const ws = new URL(page.webSocketDebuggerUrl);
      if (ws.hostname !== "127.0.0.1" && ws.hostname !== "localhost")
        throw Error("Wrong target");
      ws.hostname = "127.0.0.1";
      const socket = new WebSocket(ws);
      await new Promise((accept, fail) => {
        socket.onopen = accept;
        socket.onerror = fail;
      });
      return socket;
    } catch {
      /* wait for startup */
    }
  }
  throw Error("No isolated WebView2");
}
const socket = await connect();
const pending = new Map();
let id = 0;
socket.onmessage = (e) => {
  const packet = JSON.parse(e.data);
  const resolve = pending.get(packet.id);
  if (resolve) {
    pending.delete(packet.id);
    resolve(packet);
  }
};
async function call(method, params) {
  const n = ++id;
  const reply = new Promise((resolve) => pending.set(n, resolve));
  socket.send(JSON.stringify({ id: n, method, params }));
  const { result, error } = await reply;
  if (error) throw Error(JSON.stringify(error));
  return result;
}
const evaluate = async (expression) =>
  (await call("Runtime.evaluate", { expression, returnByValue: true })).result
    .value;
let last;
const verified = new Set();
try {
  while (Date.now() < until && verified.size < Object.keys(samples).length) {
    await delay(45);
    const destination = await evaluate(`(() => {
     const step = document.documentElement.dataset.dropPhase;
     if(!step || step==="done") return {step};
     const el = document.querySelector('[data-test-drop="'+step+'"]');
     if(!el) return {};
     const rect = el.getBoundingClientRect();
     return {step,x:rect.x+rect.width*.5,y:rect.y+rect.height*(step==="inside"?.25:.5)};
   })()`);
    const { step, x, y } = destination || {};
    if (step === "done") break;
    if (!step || step === last) continue;
    last = step;
    // The empty startup document can be replaced after WebView2 first
    // advertises its URL. Observe each drop in the rendered app document.
    await evaluate(`(() => {
      window.dropProof = null;
      window.addEventListener("drop", e => {
        window.dropProof = [e.isTrusted, e.dataTransfer.files.length];
      }, {capture:true, once:true});
    })()`);
    const data = {
      items: [],
      files: samples[step].map((p) => join(root, "Selection", p)),
      dragOperationsMask: 1,
    };
    console.log(step, x, y);
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await call("Input.dispatchDragEvent", { type, x, y, data });
      if (type === "dragOver") await delay(130);
      if (type === "drop") {
        let proof;
        for (let attempt = 0; attempt < 40 && !proof; attempt++) {
          await delay(25);
          proof = await evaluate("window.dropProof");
        }
        if (!proof?.[0] || proof[1] !== data.files.length)
          throw Error(
            "Missing native drop at " + step + " · " + JSON.stringify(proof),
          );
        verified.add(step);
      }
    }
  }
  if (verified.size !== Object.keys(samples).length)
    throw Error("Incomplete drop set");
} finally {
  socket.close();
}
