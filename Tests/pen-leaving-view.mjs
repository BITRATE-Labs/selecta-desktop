// A temporary drawing leaves at the pace it was drawn, last point first,
// without a frame that flashes and without work on the page for each frame.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { writeFileSync } from "node:fs";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { openDesk } from "./view-fixture.mjs";
import { mock } from "./fake-desk.mjs";

const folder = process.argv[2];
const { e, call, size, navigate, install, until, edge, dispose } =
  await openDesk("pen-leaving");
try {
  await install(
    mock +
      `
    joinRoom();
    const g=window.g=snap.room.group;
    Object.assign(g.settings,{annotations:true,chat_and_pins:true,dj_colors:true});
    g.annotations=[];
    let last=0;
    window.refresh=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=async(cmd,a)=>{
      if(a?.req?.cmd!=="annotate")return invoke(cmd,a);
      setTimeout(()=>{
        g.annotations=[...g.annotations,{id:++last,role:"dj-1",message:a.req.message}];
        refresh();
      },60);
      return null;
    };
    // The share of a stroke still there, from its solid line.
    window.left=()=>[...document.querySelectorAll(".sharedInk")].map(svg=>{
      const line=svg.querySelector("path:not([style])");
      const {strokeDasharray,strokeDashoffset}=getComputedStyle(line);
      const dash=parseFloat(strokeDasharray);
      if(!dash)return 1;
      const gone=parseFloat(strokeDashoffset);
      return Math.max(0,Math.min(1,1-Math.abs(gone)/(dash-4)));
    });
  `,
  );
  await size(1440, 900);
  await navigate("library=40");
  await until('!!document.querySelector(".roomPen")');
  await e(`document.head.append(Object.assign(document.createElement("style"),
    {textContent:"#root{opacity:0}.deckHint,.friendPointer{display:none}"}))`);
  const draw = async (at, ms, steps = 40) => {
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
    await mouse("mousePressed", 0);
    for (let i = 1; i <= steps; i++) {
      await mouse("mouseMoved", i / steps);
      await delay(ms / steps);
    }
    await mouse("mouseReleased", 1);
  };
  const picture = async (name) => {
    const { data } = await call("Page.captureScreenshot", {
      format: "png",
      clip: { x: 280, y: 180, width: 700, height: 520, scale: 1 },
    });
    if (folder)
      writeFileSync(`${folder}/${name}.png`, Buffer.from(data, "base64"));
    return data;
  };
  const wave = (t) => [330 + 600 * t, 330 + 90 * Math.sin(9 * t)];
  const loop = (t) => [
    620 + 120 * Math.sin(6.5 * t),
    560 - 80 * Math.cos(6.5 * t),
  ];
  await draw(wave, 900);
  await until("left().length===1");
  const rest = await picture("0-rest");
  await delay(1200);
  assert.equal(await picture("0-rest"), rest, "It rests untouched");
  await until("left()[0]<1");
  const pace = [];
  for (let i = 1; i <= 6; i++) {
    pace.push(...(await e("left()")));
    await picture(i + "-leaving");
    await delay(90);
  }
  console.log("left:", pace.map((v) => v.toFixed(2)).join(" "));
  assert.ok(pace.every((v, i) => !i || v <= pace[i - 1]));
  await until("left()[0]===0");
  await delay(250);
  const empty = await picture("7-gone");
  assert.notEqual(empty, rest);

  // Two strokes of one drawing: the second leaves, then the first.
  await e("g.annotations=[];refresh()");
  await draw(wave, 500);
  await draw(loop, 500);
  await until("left().length===2");
  const order = [];
  const start = Date.now();
  while (Date.now() - start < 9000) {
    const now = await e("left()");
    order.push(now);
    if (now.every((v) => v === 0)) break;
    if (now[1] < 0.6 && now[1] > 0.2) await picture("two-strokes");
    await delay(60);
  }
  assert.ok(order.every(([first, second]) => first === 1 || second === 0));
  assert.deepEqual(order.at(-1), [0, 0]);

  // A pinned one stays.
  await e(
    `g.annotations=[{id:90,role:"dj-1",message:{kind:"drawing",pinned:true,places:[[0,500,500]],points:[[-900,0],[900,0]],times:[0,600]}}];refresh()`,
  );
  await delay(3600);
  assert.deepEqual(await e("left()"), [1]);

  // Five at once, on a slow page's budget.
  await e(`{
    const line=k=>Array.from({length:120},(_,i)=>[Math.round(-2500+42*i),Math.round(900*Math.sin(i/6+k))]);
    g.annotations=[1,2,3,4,5].map(k=>({id:100+k,role:"dj-"+k,message:{kind:"drawing",places:[[0,500,200+100*k]],points:line(k),times:line(k).map((_,i)=>i?16:0)}}));
    refresh();
    window.gaps=[];window.renders=0;
  }`);
  await until("left().length===5&&left().some(v=>v<1)");
  await e(`{
    const seen=new MutationObserver(all=>renders+=all.length);
    seen.observe(document.querySelector(".roomMessages"),{subtree:true,childList:true,attributes:true});
    let was=performance.now();const end=was+1500;
    const frame=()=>{const now=performance.now();gaps.push(now-was);was=now;if(now<end)requestAnimationFrame(frame);else{seen.disconnect();gaps.done=true}};
    requestAnimationFrame(frame);
  }`);
  await picture("five");
  await until("gaps.done");
  const gaps = (await e("gaps")).sort((a, b) => a - b);
  const changes = await e("renders");
  console.log(
    "five leaving:",
    JSON.stringify({
      frames: gaps.length,
      median: +gaps[gaps.length >> 1].toFixed(1),
      p95: +gaps[Math.floor(gaps.length * 0.95)].toFixed(1),
      changes,
    }),
  );
  assert.equal(changes, 0, "The page changed something while they left");

  await call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await e("g.annotations=[];refresh()");
  await draw(loop, 300);
  await until(
    '(()=>{const o=+getComputedStyle(document.querySelector(".sharedInk")??document.body).opacity;return o>0&&o<1})()',
  );
  assert.deepEqual(await e("left()"), [1], "Only a fade");
  assert.deepEqual(edge.logs, []);
} finally {
  await dispose();
}
