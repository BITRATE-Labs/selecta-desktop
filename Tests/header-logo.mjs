// Exercise the header canvas by itself so every animation frame belongs to it.
import assert from "node:assert/strict";
import console from "node:console";
import { component } from "./component.mjs";

await component(
  {
    html: "<style>canvas{width:82px;height:80px}</style><main></main>",
    contents: `
      import { createRoot } from "react-dom/client";
      import { Logo } from "./src/widgets";
      import { followMotion, wakeMotion } from "./src/motion";
      const root=createRoot(document.querySelector("main"));
      const next=window.requestAnimationFrame.bind(window);
      const cancel=window.cancelAnimationFrame.bind(window);
      const pending=window.pending=new Set();
      window.requestAnimationFrame=paint=>{
        const id=next(at=>{pending.delete(id);paint(at)});
        pending.add(id);
        return id;
      };
      window.cancelAnimationFrame=id=>{pending.delete(id);cancel(id)};
      let levels;
      window.__TAURI_INTERNALS__={invoke:async cmd=>cmd==="transport_view"?
        {at:Math.round(48*performance.now()),decks:[],levels}:null};
      window.show=(master=0,bass=0)=>{
        levels={master,band_peaks:[[0,0,0,bass]]};
        wakeMotion();
      };
      window.closeLogo=()=>root.unmount();
      window.picture=()=>document.querySelector("canvas").toDataURL();
      show();
      root.render(<Logo live/>);
      followMotion(true,false);
    `,
  },
  async ({ call, read, until, navigate, logs }) => {
    const motion = (value) =>
      call("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value }],
      });
    await motion("no-preference");
    await navigate();
    await until(
      `document.querySelector("canvas")?.width===Math.round(82*devicePixelRatio)`,
    );
    await read("window.still=picture()");
    assert.equal(await read("pending.size"), 0, "silent on mount");
    await read("show(1);show(.7);show(.5)");
    await until("pending.size===1 && picture()!==still");
    await read("show()");
    await until("pending.size===0 && picture()===still");
    await read("show(0,.7)");
    await until("pending.size===1 && picture()!==still");
    await motion("reduce");
    await until("pending.size===0 && picture()===still");
    await read("show(1)");
    assert.ok(await read("pending.size===0 && picture()===still"));
    await motion("no-preference");
    await until("pending.size===1 && picture()!==still");
    await read("closeLogo()");
    assert.equal(await read("pending.size"), 0, "no callbacks after unmount");
    assert.deepEqual(logs, []);
    console.log(
      "Header wakes on master or bass, settles, and respects reduced motion.",
    );
  },
);
