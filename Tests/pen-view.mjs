// A fast pen stroke, watched on every frame while it is let go and while the
// room's copy takes its place.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { writeFileSync } from "node:fs";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

// With pictures in a folder, and another build to compare with, if given.
const [, , folder, dist] = process.argv;
// From a point to a line of many.
const distance = ([x, y], line) =>
  Math.min(
    ...line.slice(1).map(([cx, cy], i) => {
      const [bx, by] = line[i];
      const [dx, dy] = [cx - bx, cy - by];
      const t = ((x - bx) * dx + (y - by) * dy) / (dx * dx + dy * dy || 1);
      const u = Math.max(0, Math.min(1, t));
      return Math.hypot(bx + u * dx - x, by + u * dy - y);
    }),
  );
const strokes = {
  // Three turns a second, as a mouse at 500 reports a second gives them.
  circle: (t) => [
    600 + 190 * Math.sin(20 * t),
    420 - 190 * Math.cos(20 * t) + 90 * t,
  ],
  corner: (t) => (t < 0.2 ? [300 + 2500 * t, 300] : [800, 2500 * t - 200]),
};
async function draw(scale) {
  // Windows scaling. An emulated scale puts lines between the screen's pixels.
  const { e, call, navigate, install, until, edge, dispose } = await openDesk(
    "pen",
    folder,
    () => dist,
    ["--force-device-scale-factor=" + scale],
  );
  try {
    await install(
      mock +
        `
    joinRoom();
    const g=window.g=snap.room.group;
    Object.assign(g.settings,{annotations:true,chat_and_pins:true,dj_colors:true});
    g.annotations=[];
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      if(a?.req?.cmd!=="annotate")return invoke(cmd,a);
      const mark={id:(g.annotations.at(-1)?.id??0)+1,role:snap.room.role,message:a.req.message};
      setTimeout(()=>{
        g.annotations=[mark];
        snap.token++;
        dispatchEvent(new Event("desk-changed"));
      },200);
      return null;
    };
    // Every pen line on the page, as points on the screen.
    window.lines=()=>[...document.querySelectorAll(
      ".roomPen[data-drawing]>svg>:last-child,.sharedInk>:last-child")]
      .filter(el=>el.getTotalLength())
      .map(el=>{
        const m=el.getScreenCTM(),size=el.getTotalLength();
        return Array.from({length:201},(_,i)=>{
          const p=el.getPointAtLength(size*i/200).matrixTransform(m);
          return [p.x,p.y];
        });
      });
    window.watch=()=>{
      window.frames=[];
      const frame=()=>{
        frames.push(lines());
        if(!window.enough)requestAnimationFrame(frame);
      };
      window.enough=false;
      requestAnimationFrame(frame);
    };
    window.moves=[0,0];
    addEventListener("pointermove",e=>{
      moves[0]++;
      moves[1]+=e.getCoalescedEvents().length;
    },true);
    // The light that changed between two pictures, as a share of the stroke's.
    window.changed=async(...pictures)=>{
      const [a,b]=await Promise.all(pictures.map(async data=>{
        const image=new Image();
        image.src="data:image/png;base64,"+data;
        await image.decode();
        const c=document.createElement("canvas");
        c.width=image.width;c.height=image.height;
        const x=c.getContext("2d");
        x.drawImage(image,0,0);
        return x.getImageData(0,0,c.width,c.height).data;
      }));
let ink=0,changed=0;
      for(let i=0;i<a.length;i++){
        ink+=Math.abs(a[i]-a[i%4]);
        changed+=Math.abs(a[i]-b[i]);
      }
      return changed/ink;
    };
  `,
    );
    await call("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 0,
      mobile: false,
    });
    await navigate("library=40");
    await until('!!document.querySelector(".roomPen")');
    // Only the pen shows. The desk below still says what a stroke belongs to.
    await e(`document.head.append(Object.assign(document.createElement("style"),
    {textContent:"#root{opacity:0}.pointers,.deckHint{display:none}"}))`);
    for (const [name, at] of Object.entries(strokes)) {
      const mouse = (type, t) => {
        const [x, y] = at(t).map(Math.round);
        return call("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          modifiers: 1,
          clickCount: 1,
        });
      };
      const picture = async () =>
        (
          await call("Page.captureScreenshot", {
            format: "png",
            clip: { x: 280, y: 200, width: 560, height: 480, scale: 1 },
          })
        ).data;
      await e("moves=[0,0]");
      await mouse("mousePressed", 0);
      const sent = [];
      for (let n = 1; n <= 200; n++) {
        sent.push(mouse("mouseMoved", n / 500));
        if (n % 8 === 0) await delay(16);
      }
      await Promise.all(sent);
      await e(
        "new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))",
      );
      const held = await picture();
      await e("watch()");
      await delay(60);
      await mouse("mouseReleased", 0.4);
      await until("frames.length>8");
      const loose = await picture();
      await until('!!document.querySelector(".roomMessages .sharedInk")');
      await delay(100);
      const echoed = await picture();
      const seen = await e("enough=true;frames");
      const [start] = seen[0];
      const far = Math.max(
        ...seen.map((lines) =>
          lines.length === 1
            ? Math.max(...lines[0].map((p) => distance(p, start)))
            : Infinity,
        ),
      );
      const [events, reports] = await e("moves");
      const tip = start.at(-1);
      const cursor = at(0.4).map(Math.round);
      const pixels = await e(
        `Promise.all([${JSON.stringify(loose)},${JSON.stringify(echoed)}].map(p=>changed(${JSON.stringify(held)},p)))`,
      );
      if (folder)
        for (const [when, data] of Object.entries({ held, loose, echoed }))
          writeFileSync(
            `${folder}/${name}-${scale}x-${when}.png`,
            Buffer.from(data, "base64"),
          );
      const result = {
        frames: seen.length,
        moved: +far.toFixed(2),
        behind: +Math.hypot(tip[0] - cursor[0], tip[1] - cursor[1]).toFixed(2),
        changed: pixels.map((v) => +v.toFixed(3)),
        events,
        reports,
        points: await e("g.annotations[0].message.points.length"),
      };
      console.log(name, scale + "x", JSON.stringify(result));
      if (!dist) {
        assert.ok(result.moved < 1, "The stroke moved when it was let go");
        assert.ok(result.behind < 1, "The stroke trails the pointer");
        assert.ok(
          Math.max(...result.changed) < 0.1,
          "The stroke looks different after it is let go",
        );
      }
      await e(
        'g.annotations=[];snap.token++;dispatchEvent(new Event("desk-changed"))',
      );
      await until('!document.querySelector(".sharedInk")');
    }
    assert.deepEqual(edge.logs, []);
  } finally {
    await dispose();
  }
}
for (const scale of [1, 1.25, 1.5, 2]) await draw(scale);
