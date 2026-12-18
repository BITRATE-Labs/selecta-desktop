import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { root, socket, until, evaluate, call } from "./lab-webview.mjs";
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
let last;
const verified = new Set();
try {
  while (Date.now() < until && verified.size < Object.keys(samples).length) {
    await delay(45);
    const destination = await evaluate(`(() => {
     const step = document.documentElement.dataset.dropPhase;
     if(!step || step==="done") return {step};
     const el = document.querySelector(document.documentElement.dataset.dropTarget);
     if(!el) return {};
     const rect = el.getBoundingClientRect();
     if(!rect.width || !rect.height) return {};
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
