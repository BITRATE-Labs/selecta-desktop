import assert from "node:assert/strict";
import console from "node:console";
import process from "node:process";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { call, install, navigate, e, until, shot, dispose } = await openDesk(
  "overview-snap",
  process.argv[2],
  () => process.argv[3],
);
const hz = 48000;
const code =
  mock +
  `
  const b=snap.view.board, [lead,follow]=b.decks;
  snap.room.online=true;
  b.tempo_master=0;
  // Both decks reach Master, so each is a target for the other.
  b.cross=0;
  for(const song of songs) {
    song.phrases=[];
    delete song.primary_drop;
    song.marks.bpm=120;
  }
  for(const d of b.decks) {
    d.marks.bpm=120;
    d.marks.drop=0;
  }
  lead.playing=true;
  lead.pos=40.125*48000;
  follow.pos=160*48000;
  localStorage.setItem("selecta-control-choices-v1",JSON.stringify({live:true,mute:true}));
  window.overview=()=>document.querySelector('[data-point=overview1]');
  // The middle of a line, wherever its width puts the edges.
  const middle=el=>{const r=el.getBoundingClientRect();return r.x+r.width/2-overview().getBoundingClientRect().x};
  window.guide=()=>{
    const box=overview(), line=box?.querySelector(".overviewSnap:not([hidden])");
    return line ? middle(line) : null;
  };
  window.guides=()=>Array.from(overview().querySelectorAll(".overviewSnap:not([hidden])"), el=>({
    x:middle(el),
    opacity:Number(getComputedStyle(el).opacity),
    inert:getComputedStyle(el).pointerEvents==="none"
  }));
  window.live=()=>document.querySelector('[data-id=live-load]');
  window.refresh=()=>{snap.token++;dispatchEvent(new Event("desk-changed"))};
  window.actions=()=>sent.filter(r=>r.change?.side===1);
  window.waveSets=0;
  window.waveClears=0;
  const send=Worker.prototype.postMessage;
  Worker.prototype.postMessage=function(message,...extra){
    if(message?.op==="set" && message.lane)waveSets++;
    return send.call(this,message,...extra);
  };
  const clear=CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect=function(...args){
    if(this.canvas.closest(".wave.overview"))waveClears++;
    return clear.apply(this,args);
  };
`;
try {
  await install(code);
  await navigate("decks=2");
  await until(
    '!!window.overview && overview()?.dataset.bins && overview()?.querySelector(".overviewSnap") && live()?.ariaPressed==="true"',
  );
  const { left, y, width } = await e(`(() => {
    const r=overview().getBoundingClientRect();
    return {left:r.left, y:r.top+r.height/2, width:r.width};
  })()`);
  const x = (seconds) => Math.round(left + (seconds * width) / 300);
  const mouse = (type, x, held = false, shift = false, offset = 0) =>
    call("Input.dispatchMouseEvent", {
      type,
      x,
      y: y + offset,
      modifiers: shift ? 8 : 0,
      button: type === "mouseMoved" && !held ? "none" : "left",
      buttons: held ? 1 : 0,
      clickCount: type === "mouseMoved" ? 0 : 1,
    });
  async function click(px, shift = false) {
    await e("sent.length=0");
    await mouse("mousePressed", px, true, shift);
    await mouse("mouseReleased", px, false, shift);
    await until("actions().length");
    const actions = await e("actions()");
    assert.equal(actions.length, 1, JSON.stringify(actions));
    return actions[0];
  }
  async function at(seconds) {
    const offset = (seconds * width) / 300;
    await until("guide()!=null && Math.abs(guide()-" + offset + ")<1");
  }

  const readLine = async (pixels) => {
    await mouse("mouseMoved", x(104.125) + pixels);
    const lines = await e("guides()");
    assert.ok(lines.length > 1 && lines.every((g) => g.inert));
    const near = lines.find((g) => Math.abs(g.x - (104.125 * width) / 300) < 1);
    assert.ok(near, JSON.stringify(lines));
    return near.opacity;
  };
  await e(
    "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))",
  );
  await e("waveClears=0;waveSets=0");
  const far = await readLine(38);
  const middle = await readLine(15);
  const close = await readLine(3);
  assert.ok(far > 0 && far < middle && middle < close && close <= 1);
  assert.deepEqual(await e("[waveSets,waveClears]"), [0, 0]);
  console.log("Overview opacity at 38, 15 and 3 pixels", far, middle, close);
  await at(104.125);
  await e("lead.pos+=48000; refresh()");
  await at(105.125);
  await shot("phrase");
  const px = x(105.125) + 2;
  const start = await click(px);
  assert.equal(start.change.op, "align_point");
  assert.equal(start.change.overview_snap, "paused");
  // Smart mute is on here, and only applies to loads.
  assert.ok(!start.catch && !start.change.mute_on_load);
  assert.equal(start.change.align.leader, 0);
  assert.equal(start.change.value - start.change.align.at, 64 * hz);

  await e("sent.length=0");
  await mouse("mousePressed", x(60), true);
  await mouse("mouseMoved", px, true);
  await at(105.125);
  await e("lead.pos+=48000; refresh()");
  await at(106.125);
  assert.deepEqual(await e("actions()"), []);
  await mouse("mouseReleased", px);
  await until("actions().length");
  assert.deepEqual(await e("actions().map(({change:c})=>[c.op,c.value])"), [
    ["seek", 106.125 * hz],
  ]);
  await e("sent.length=0");
  await mouse("mousePressed", px, true);
  await mouse("mouseMoved", px, true, false, 8);
  await mouse("mouseReleased", px);
  await until("actions().length");
  assert.deepEqual(await e("actions().map(r=>r.change.op)"), ["seek"]);
  const exact = await click(px, true);
  assert.equal(exact.change.op, "seek");
  assert.equal(
    exact.change.value,
    Math.round(((px - left) * 300 * hz) / width),
  );
  assert.equal(await e("guide()"), null);
  await mouse("mouseMoved", x(114.125));
  assert.ok((await e("guides()")).length > 1);
  assert.equal((await click(x(114.125))).change.op, "seek");

  await e("live().click()");
  await until('live().ariaPressed==="false"');
  const paused = await click(px);
  assert.equal(paused.change.op, "seek");
  assert.equal(paused.change.value, 106.125 * hz);
  await e("live().click()");
  await until('live().ariaPressed==="true"');
  await e("follow.playing=true;refresh()");
  await until(
    'document.querySelector("[data-id=play1]")?.ariaLabel.startsWith("Pause")',
  );
  const rolling = await click(px);
  assert.equal(rolling.change.op, "align_point");
  assert.equal(rolling.change.overview_snap, "playing");
  assert.ok(!rolling.catch);
  assert.ok(!rolling.change.mute_on_load);
  await e("sent.length=0");
  await mouse("mousePressed", x(60), true);
  await mouse("mouseMoved", px, true);
  await until('actions().some(r=>r.change.op==="scrub_to")');
  await e("follow.playing=false;refresh()");
  await until(
    'document.querySelector("[data-id=play1]")?.ariaLabel.startsWith("Play")',
  );
  await mouse("mouseReleased", px);
  await until('actions().some(r=>r.change.op==="end_scrub")');
  assert.ok(
    await e(
      'actions().every(r=>["scrub_to","end_scrub"].includes(r.change.op))',
    ),
  );
  await e("lead.playing=false;refresh()");
  await until("guide()==null");
  assert.equal((await click(px)).change.op, "seek");
  console.log(
    "Overview follows a moving phrase. Only a Live Load click starts a paused deck, at its own fader level.",
  );
} finally {
  await dispose();
}
