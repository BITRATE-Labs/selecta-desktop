// A synthetic desk supplies the same one-shot notification as the load policy.
// Run against the isolated desktop bundle with node Tests/auto-fader-view.mjs.
import assert from "node:assert/strict";
import console from "node:console";
import { mock } from "./fake-desk.mjs";
import { openDesk } from "./view-fixture.mjs";

const { install, call, navigate, size, until, e, shot, edge, dispose } =
  await openDesk("fader-lift");
const motion = (value) =>
  call("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });
const scene =
  mock +
  `
  window.channelRail = i => document.querySelector('.channelGain .rail[data-signal="'+i+'.fader"]');
  window.flash = i => window.dispatchEvent(new CustomEvent('selecta-fader-lift',{detail:{side:i}}));
  window.level = (i,n) => {snap.view.board.decks[i].fader=n;snap.token++;};
  window.measure = i => {
    const rail=channelRail(i), base=rail.querySelector('.railBase');
    const cap=base.querySelector('.cap:not(.ghostCap)'), wake=base.querySelector('.faderFlash');
    const opacity=wake?[...wake.children].map(s=>+getComputedStyle(s).opacity):[];
    const control=base.querySelector('input'), r=control.getBoundingClientRect(), c=cap.getBoundingClientRect();
    const y=c.top+c.height/2;
    return {
      y, path:base.getBoundingClientRect().height,
      bounds:[r.x,r.y,r.width,r.height], value:control.valueAsNumber,
      clickable:document.elementFromPoint(c.x+c.width/2,y)===control,
      wakes:document.querySelectorAll('.faderFlash').length,
      sparks:wake?.childElementCount??0, hidden:wake?.ariaHidden,
      tint:wake&&getComputedStyle(wake).color,
      accent:getComputedStyle(rail.closest('.channel')).borderTopColor,
      glow:getComputedStyle(cap,'::before').boxShadow,
      animations:rail.getAnimations({subtree:true}).map(a=>a.animationName),
      travel:cap.getAnimations().find(a=>a.animationName==='faderLift')?.effect.getTiming().duration,
      opacity, visible:opacity.filter(a=>a>0.15).length
    };
  };
  window.frame = (i,t) => {
    for(const a of channelRail(i).getAnimations({subtree:true})){
      a.pause();
      a.currentTime=t;
    }
    return measure(i);
  };
  window.controlsSent=()=>sent.filter(x=>x.change).map(x=>x.change.op);
`;
async function move(side, value) {
  await e(`level(${side},${value})`);
  await until(`channelRail(${side})?.dataset.shown==="${value}"`);
}

async function checkTravel(side, width, height) {
  await size(width, height);
  await move(side, 0);
  const bottom = await e(`measure(${side})`);
  await move(side, 1);
  const top = await e(`measure(${side})`);
  assert.equal(
    top.wakes,
    0,
    "a normal snapshot change cannot trigger the lift",
  );
  assert.ok(top.path > 0 && Math.abs(bottom.y - top.y - top.path) < 0.5);
  const frames = await e(`flash(${side}); [0,70,115].map(t=>frame(${side},t))`);
  await shot("fader-lift-" + width);
  frames.push(...(await e(`[160,285,330].map(t=>frame(${side},t))`)));
  await shot("fader-fade-" + width);
  frames.push(...(await e(`[395,460].map(t=>frame(${side},t))`)));
  const [start, rising, trail, arrived, settled, fading, last, gone] = frames;
  assert.equal(start.travel, 160);
  assert.ok(
    Math.abs(start.y - bottom.y) < 0.5,
    JSON.stringify({ start, bottom }),
  );
  assert.ok(start.y > rising.y && rising.y > arrived.y);
  assert.ok(
    Math.abs(arrived.y - top.y) < 0.5 && Math.abs(settled.y - top.y) < 0.5,
  );
  assert.equal(trail.wakes, 1);
  assert.equal(trail.hidden, "true");
  assert.equal(trail.sparks, 5);
  assert.ok(trail.visible >= 3);
  assert.ok(fading.visible >= 3, "Sparks outlast the 320ms rail glow");
  assert.ok(
    fading.opacity.every(
      (a, i) =>
        settled.opacity[i] > a &&
        a > last.opacity[i] &&
        last.opacity[i] > 0 &&
        gone.opacity[i] === 0,
    ),
    "Each spark fades to transparent",
  );
  assert.equal(trail.tint, top.accent);
  assert.notEqual(trail.glow, "none");
  for (const state of frames) {
    assert.deepEqual(state.bounds, top.bounds);
    assert.equal(state.value, 1);
    assert.equal(state.clickable, true);
  }
  console.log(
    width,
    height,
    "channel",
    side + 1,
    "travel",
    top.path,
    "px, visible sparks",
    trail.visible,
    "at 115ms,",
    fading.visible,
    "at 330ms",
  );
  await until(`!document.querySelector(".faderFlash")`);
}

try {
  await motion("no-preference");
  await install(scene);
  await navigate("playing&library=12&decks=4");
  await until("!!channelRail(3)");
  await e("flash(-1);flash(9);flash('0')");
  assert.equal(await e("measure(0).wakes"), 0);
  await checkTravel(0, 1100, 720);
  await checkTravel(3, 1920, 1080);
  assert.deepEqual(await e("controlsSent()"), []);

  // Exercise the actual Play handler and snapshot effect together. A mirror of
  // a manual fader change, and a repeat paint, must never replay the effect.
  await e(`void (snap.deck_settings.solo_fader=true, snap.view.board.decks[3].owner="solo",
    snap.view.board.decks[3].solo_fader="waiting", snap.view.board.decks.forEach(d=>d.playing=false),
    window.lifts=[], window.addEventListener("selecta-fader-lift",ev=>lifts.push(ev.detail.side)),
    sent.length=0, level(3,0))`);
  await until("channelRail(3).dataset.shown==='0'");
  await e("document.querySelector('[data-id=play3]').click()");
  await until("sent.some(r=>r.change?.op==='play')");
  assert.deepEqual(await e("lifts"), []);
  // Exercise native animationend cleanup too. Finishing the rail glow must
  // leave every staggered spark attached until it finishes.
  await e(`window.finished=[];
    channelRail(3).addEventListener("animationend",ev=>finished.push(ev.animationName));
    void (snap.view.board.decks[3].solo_fader='raised',level(3,1))`);
  await until("measure(3).wakes===1 && channelRail(3).dataset.shown==='1'");
  await e("snap.token++");
  await until("measure(3).wakes===0");
  assert.deepEqual(await e("lifts"), [3]);
  assert.equal(await e("finished.filter(name=>name==='faderSpark').length"), 5);
  assert.deepEqual(await e("controlsSent()"), ["play"]);

  // The choice stays in the bar with every fader on a controller, and in a
  // room, where it moves only your own decks.
  const raise = `document.querySelector('footer [aria-label="Raise fader"]')`;
  await e(`void (snap.midi_targets=[..."abcdefgh"].map(d=>d+".fader"),
    joinRoom(), snap.token++)`);
  await until(`!${raise}.disabled && ${raise}.ariaPressed==="true"`);
  for (const width of [1920, 1440, 1100]) {
    await size(width, 900);
    await shot("raise-fader-room-" + width);
  }
  await size(1920, 1080);
  await e(`void (snap.midi_targets=[], snap.token++)`);

  // Deliver the event immediately before the new snapshot. The glow stays
  // hidden until the real fader and its accessible value are both at 1.
  await move(0, 0);
  assert.deepEqual(await e("flash(0);level(0,1);measure(0).animations"), []);
  await until("channelRail(0).dataset.shown==='1' && measure(0).wakes===1");
  await until("measure(0).wakes===0");
  assert.equal(
    await e(
      "channelRail(0).querySelector('.cap').style.getPropertyValue('--lift-distance')",
    ),
    "",
  );

  const interrupted = await e(`(()=>{
    flash(0);flash(0);
    const active=measure(0);
    const target=channelRail(0).querySelector('input');
    const handled=target.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true,cancelable:true}));
    return {active,handled,after:measure(0)};
  })()`);
  assert.equal(interrupted.active.wakes, 1);
  assert.ok(interrupted.handled);
  assert.equal(interrupted.after.wakes, 0);
  assert.equal(interrupted.after.value, 1);

  await motion("reduce");
  const quiet = await e("const before=measure(0);flash(0);[before,measure(0)]");
  assert.equal(quiet[1].y, quiet[0].y);
  assert.equal(quiet[1].sparks, 0);
  assert.deepEqual(quiet[1].animations, []);
  assert.notEqual(quiet[1].glow, "none");
  await until("measure(0).wakes===0");
  assert.deepEqual(await e("controlsSent()"), ["play"]);
  assert.deepEqual(edge.logs, []);
  console.log(
    "Automatic fader motion, cleanup, pointer input and reduced motion passed.",
  );
} finally {
  await dispose();
}
