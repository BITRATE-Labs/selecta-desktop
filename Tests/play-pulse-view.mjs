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

// Behind the head the ring only gets darker. A dip before the peak would
// split the light. White adds red to the green ring.
async function checkTail() {
  const clip = await e(`(async () => {
    const animation = spin();
    animation.pause();
    await animation.ready;
    animation.currentTime = animation.effect.getTiming().duration * 1.6;
    const { x, y, width, height } = face().getBoundingClientRect();
    return { x, y, width, height, scale: 4 };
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
    const ctx = new OffscreenCanvas(img.width, img.height).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const at = rim(2);
    return Array.from({ length: 50 }, (_, i) => {
      const { x, y } = at(.6 - .84 + i * .84 / 49);
      return ctx.getImageData((x + 2) * 4, (y + 2) * 4, 1, 1).data[0];
    });
  })()`);
  const peak = Math.max(...red);
  assert.ok(peak > 250 && peak - red[0] > 150, "a bright head: " + red);
  let high = red[0];
  for (const value of red) {
    assert.ok(value >= high - 6, "a second bright spot in the tail: " + red);
    if (value === peak) break;
    high = Math.max(high, value);
  }
}

// The light passes every part of the edge at the same speed.
async function checkTravel() {
  const error = await e(`(async()=>{
    const a=spin(), el=a.effect.target, at=rim(0);
    a.pause();
    await a.ready;
    const {width:w,height:h}=face().getBoundingClientRect();
    let worst=0;
    for(let i=0;i<240;i++){
      a.currentTime=(1+i/240)*a.effect.getTiming().duration;
      const m=new DOMMatrix(getComputedStyle(el).transform);
      const p=at(i/240), x=p.x-w/2, y=p.y-h/2;
      // Across the direction the light points in.
      worst=Math.max(worst,Math.abs(x*m.a+y*m.b));
    }
    a.play();
    return worst;
  })()`);
  assert.ok(error < 0.6, "off by " + error + " px");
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
    // Points on the outline of the button, from the middle of the top on.
    window.rim=(inset)=>{
      const b=face().getBoundingClientRect(), w=b.width-2*inset, h=b.height-2*inset, r=Math.min(w,h)/2;
      const path=document.createElementNS("http://www.w3.org/2000/svg","path");
      const arc=(x,y)=>"A"+r+" "+r+" 0 0 1 "+x+" "+y;
      path.setAttribute("d","M"+w/2+" 0H"+(w-r)+arc(w,r)+"V"+(h-r)+arc(w-r,h)+"H"+r+arc(0,h-r)+"V"+r+arc(r,0)+"Z");
      const length=path.getTotalLength();
      return (share)=>path.getPointAtLength((share+1)%1*length);
    };
    window.boxes=()=>{
      const r=face().getBoundingClientRect();
      const icon=face().querySelector(":scope > svg").getBoundingClientRect();
      const cx=r.x+r.width/2,cy=r.y+r.height/2;
      return {point:document.elementFromPoint(cx,cy)?.closest("button")===face(),
        centered:Math.abs(cx-icon.x-icon.width/2)<1&&Math.abs(cy-icon.y-icon.height/2)<1,
        size: Math.min(icon.width,icon.height), width:r.width, height:r.height,
        fixed: Math.abs(r.width - face().querySelector(".playPulse").getBoundingClientRect().width) < 1 &&
          Math.abs(r.height - face().querySelector(".playPulse").getBoundingClientRect().height) < 1,
        corners: getComputedStyle(face()).borderRadius===getComputedStyle(face().querySelector(".playPulse")).borderRadius &&
          Math.abs(parseFloat(getComputedStyle(face()).borderRadius) - Math.min(r.width,r.height)/2) < 1.5};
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
    await checkTravel();
    console.log(w, state);
    await capture(w);
    if (w === 1920) await checkTail();
    if (w === 1366) await shot("play");
  }
  for (const [width, height] of [
    [128, 36],
    [42, 110],
    [95, 201],
    [201, 95],
    [70, 70],
  ]) {
    await e(
      `face().style.cssText="width:${width}px;height:${height}px;--round:${Math.min(width, height) / 2}px"`,
    );
    await delay(80);
    await checkTravel();
  }
  await e("face().style.cssText=''");
  await delay(80);
  const point = await e(
    "(()=>{const r=face().getBoundingClientRect();window.hoverSpin=spin();return {x:r.x+r.width/2,y:r.y+r.height/2}})()",
  );
  await call("Input.dispatchMouseEvent", { type: "mouseMoved", ...point });
  await until(
    'getComputedStyle(face().querySelector(".pauseHint")).opacity==="1"',
  );
  assert.ok(
    await e(`(()=>{
    const r=face().getBoundingClientRect(), icon=face().querySelector(".pauseHint svg").getBoundingClientRect();
    return getComputedStyle(face().querySelector(":scope > svg")).opacity==="0" &&
      hoverSpin===spin() && icon.height>=12 &&
      Math.abs(r.x+r.width/2-icon.x-icon.width/2)<1 && Math.abs(r.y+r.height/2-icon.y-icon.height/2)<1;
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
  // Updates from the desk leave the light where it is.
  const steps = await e(`(async()=>{
    window.original=spin();
    const steps=[];
    let last=original.currentTime, at=document.timeline.currentTime;
    for(let i=0;i<30;i++){
      changeDeck({pos:48000*i,high:i%2});
      await new Promise(done=>setTimeout(done,20));
      await new Promise(requestAnimationFrame);
      const now=spin().currentTime, time=document.timeline.currentTime;
      steps.push(Math.abs(now-last-(time-at)));
      last=now;at=time;
    }
    return original===spin() ? steps : [];
  })()`);
  assert.equal(steps.length, 30, "the same light all along");
  assert.ok(Math.max(...steps) < 1, "a jump: " + steps);
  await e("changeDeck({pos:120000,pitch:8})");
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
