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
    if (w === 1366) await shot("play");
  }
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
