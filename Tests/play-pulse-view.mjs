import assert from "node:assert/strict";
import console from "node:console";
import { Buffer } from "node:buffer";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, call, shot, navigate, e, size, until, edge, dispose } =
  await openDesk("pulse");
const motion = (value) =>
  call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });

// At this angle the tail runs along the straight top edge, left to right.
// White adds red to the green face. A dip before the peak splits the wave.
async function checkTail() {
  const clip = await e(`(async () => {
    const animation = spin();
    animation.pause();
    await animation.ready;
    animation.currentTime = animation.effect.getTiming().duration * 1.28;
    const { x, y, width } = face().getBoundingClientRect();
    const inset = Math.ceil(parseFloat(getComputedStyle(face()).borderRadius)) + 1;
    return { x: Math.round(x) + inset, y: Math.round(y) + 1,
      width: Math.round(width) - 2 * inset, height: 1, scale: 1 };
  })()`);
  const { data } = await call("Page.captureScreenshot", {
    format: "png",
    clip,
  });
  await e("spin().play()");
  const red = await e(`(async () => {
    const img = new Image();
    img.src = "data:image/png;base64,${data}";
    await img.decode();
    const ctx = new OffscreenCanvas(img.width, 1).getContext("2d");
    ctx.drawImage(img, 0, 0);
    return [...ctx.getImageData(0, 0, img.width, 1).data].filter((_, i) => i % 4 === 0);
  })()`);
  const peak = Math.max(...red);
  assert.ok(peak - red[0] > 64, "the wave reaches the top edge");
  let high = red[0];
  for (const value of red) {
    assert.ok(value >= high - 4, "a second bright spot in the tail: " + red);
    if (value === peak) break;
    high = Math.max(high, value);
  }
}

async function capture(width) {
  if (!process.argv[2]) return;
  const rect = await e("face().getBoundingClientRect().toJSON()");
  const clip = {
    x: Math.floor(rect.x) - 8,
    y: Math.floor(rect.y) - 8,
    width: Math.ceil(rect.width) + 16,
    height: Math.ceil(rect.height) + 16,
    scale: 3,
  };
  const { data } = await call("Page.captureScreenshot", {
    format: "png",
    clip,
  });
  writeFileSync(
    join(process.argv[2], "play-" + width + ".png"),
    Buffer.from(data, "base64"),
  );
}
const spin = "window.spin()";
const press = (id) =>
  e("document.querySelector('[data-id=\"" + id + "\"]').click()");
try {
  await motion("no-preference");
  await install(
    mock +
      `
    window.face=()=>document.querySelector('[data-id="play0"]');
    window.spin=()=>face()?.querySelector(".playGlint")?.getAnimations()[0];
    window.changeDeck=o=>{Object.assign(snap.view.board.decks[0],o);snap.token++;};
    window.boxes=()=>{
      const r=face().getBoundingClientRect();
      const t=face().querySelector(".playGlint").getBoundingClientRect();
      const icon=face().querySelector(":scope > svg").getBoundingClientRect();
      const cx=r.x+r.width/2,cy=r.y+r.height/2;
      return {point:document.elementFromPoint(cx,cy)?.closest("button")===face(),
        centered:Math.abs(cx-t.x-t.width/2)<1&&Math.abs(cy-t.y-t.height/2)<1,
        size: Math.min(icon.width,icon.height), width:r.width, height:r.height,
        fixed: Math.abs(r.width - face().querySelector(".playPulse").getBoundingClientRect().width) < 1 &&
          Math.abs(r.height - face().querySelector(".playPulse").getBoundingClientRect().height) < 1,
        corners: getComputedStyle(face()).borderRadius===getComputedStyle(face().querySelector(".playPulse")).borderRadius &&
          parseFloat(getComputedStyle(face()).borderRadius) < r.width/2};
    };
  `,
  );
  await navigate("playing&library=100");
  await until("!!" + spin);
  assert.equal(await e("document.querySelectorAll('.playPulse').length"), 2);
  for (const [w, h] of [
    [1366, 768],
    [1920, 1080],
    [3840, 2160],
  ]) {
    await size(w, h);
    await delay(150);
    const state = await e("boxes()");
    assert.ok(
      state.point &&
        state.centered &&
        state.size >= 12 &&
        state.fixed &&
        state.corners,
      JSON.stringify(state),
    );
    console.log(w, state);
    await capture(w);
    if (w === 1920) await checkTail();
    if (w === 1366) await shot("play");
  }
  const point = await e(
    "(()=>{const r=face().getBoundingClientRect();window.hoverSpin=spin();return {x:r.x+r.width/2,y:r.y+r.height/2}})()",
  );
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await until(
    'getComputedStyle(face().querySelector(".pauseHint")).opacity==="1"',
  );
  assert.ok(
    await e(`(()=>{
    const hint=face().querySelector(".pauseHint"), r=face().getBoundingClientRect(), c=hint.getBoundingClientRect();
    return getComputedStyle(face().querySelector(":scope > svg")).opacity==="0" &&
      hoverSpin===spin() && c.width<r.width*.8 && c.height<r.height*.8 &&
      hint.querySelector("svg").getBoundingClientRect().height>=12;
  })()`),
  );
  await capture("pause");
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", x: 1, y: 1 });
  await until(
    'getComputedStyle(face().querySelector(".pauseHint")).opacity==="0"',
  );
  const glyph = await e("face().querySelector(':scope > svg').innerHTML");
  assert.match(await e("face().ariaLabel"), /^Pause /);
  const first = await e("spin().currentTime");
  await delay(260);
  assert.ok((await e("spin().currentTime")) > first + 100);
  await e("window.original=spin();changeDeck({pos:120000,pitch:8})");
  await until("spin()?.playbackRate===1.08");
  assert.equal(await e("original===spin()"), true);
  await e("changeDeck({jog:{touch:true,frames:0,velocity:1}})");
  await until("spin()?.playbackRate===0");
  await e("changeDeck({jog:{reverse:true,frames:0}})");
  await until("spin()?.playbackRate===-1.08");
  await e("changeDeck({playing:false,jog:null})");
  await until("!spin() && !face().querySelector('.playPulse')");
  assert.equal(await e("face().querySelector('.pauseHint')===null"), true);
  assert.equal(
    await e("face().querySelector(':scope > svg').innerHTML"),
    glyph,
  );
  assert.match(await e("face().ariaLabel"), /^Play /);
  await e("changeDeck({playing:true,pitch:8,starts:2})");
  await until("!!spin()");
  await motion("reduce");
  await until("!spin()");
  await motion("no-preference");
  await until("spin()?.playbackRate===1.08");
  await size(1366, 768);
  await press("viewPrefs");
  await press("options-Decks");
  await press("pref-playPulse");
  await until("!document.querySelector('.playPulse')");
  await press("doneView");
  await navigate("playing&library=100&again");
  await until("!!face()");
  assert.equal(await e("!!spin()"), false);
  assert.deepEqual(edge.logs, []);
  console.log(
    "The edge pulse follows playback and pitch without intercepting clicks. Pause, reduced motion and saved opt-out passed.",
  );
} finally {
  await dispose();
}
